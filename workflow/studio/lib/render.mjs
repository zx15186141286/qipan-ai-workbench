import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { HttpError } from './provider.mjs';
import { productionFor, validateSelections } from './workflow.mjs';
import { writeZip } from './zip.mjs';
import { assemblyFor } from './assembly.mjs';
import { compositionSource, captionsSource, effectsSource, renderReadme } from '../render/source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ids = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const extensions = { image: ['.png', '.jpg', '.jpeg', '.webp'], video: ['.mp4', '.webm'], audio: ['.mp3', '.wav', '.ogg'] };
let renderQueue = Promise.resolve();
let pendingRenders = 0;

const safeId = value => { if (!ids.test(value || '')) throw new HttpError(400, 'Invalid render identifier.'); return value; };
const within = (parent, child) => { const relative = path.relative(parent, child); return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative); };
const atomic = async (filename, value) => { const temporary = filename + '.' + randomUUID() + '.tmp'; await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 }); await rename(temporary, filename); };
const clone = value => structuredClone(value);

const effectTypes = ['flash', 'shake', 'grain', 'glitch', 'lightleak', 'particles'];

/** 分镜里的 effects 是用户可编辑的数组；渲染前统一裁剪到白名单和合法区间。 */
function normalizeEffects(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).map(item => {
    const type = effectTypes.includes(item?.type) ? item.type : '';
    if (!type) return null;
    const at = Number(item.at ?? 0);
    const duration = Number(item.duration ?? 0.4);
    const intensity = Number(item.intensity ?? 0.6);
    return {
      type,
      at: Number.isFinite(at) ? Math.min(600, Math.max(0, at)) : 0,
      duration: Number.isFinite(duration) ? Math.min(10, Math.max(0.05, duration)) : 0.4,
      intensity: Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0.6,
    };
  }).filter(Boolean);
}

function optionsFor(input = {}) {
  const volume = (name, fallback) => {
    const value = Number(input[name] ?? fallback);
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new HttpError(400, `${name} must be between 0 and 1.`);
    return value;
  };
  if (input.subtitles !== undefined && typeof input.subtitles !== 'boolean') throw new HttpError(400, 'Subtitles must be enabled or disabled.');
  return { subtitles: input.subtitles !== false, bgmVolume: volume('bgmVolume', 0.22), sfxVolume: volume('sfxVolume', 0.8), voiceVolume: volume('voiceVolume', 1), fit: input.fit === 'cover' ? 'cover' : 'contain' };
}

async function checkedProjectDirectory(workspace, projectId) {
  const root = await realpath(workspace);
  const directory = await realpath(path.join(root, 'projects', safeId(projectId))).catch(() => { throw new HttpError(404, 'Render project folder was not found.'); });
  if (!within(root, directory)) throw new HttpError(400, 'Project folder must stay inside the workspace.');
  return directory;
}

async function checkedAsset(directory, asset) {
  safeId(asset.id);
  const relative = String(asset.path || '').replaceAll('\\', '/');
  const extension = path.extname(relative).toLowerCase();
  if (!extensions[asset.kind]?.includes(extension) || !/^assets\/[a-zA-Z0-9_.-]+$/.test(relative) || path.isAbsolute(relative)) throw new HttpError(400, 'Render assets must be imported project media.');
  const assetsDirectory = await realpath(path.join(directory, 'assets')).catch(() => { throw new HttpError(400, 'The project assets folder is missing. Import the media again.'); });
  const filename = await realpath(path.join(directory, relative)).catch(() => { throw new HttpError(400, 'An imported render asset is missing. Import it again.'); });
  if (!within(directory, assetsDirectory) || !within(assetsDirectory, filename) || !(await stat(filename)).isFile()) throw new HttpError(400, 'Render asset paths must stay inside the project assets folder.');
  return { filename, public: { id: asset.id, kind: asset.kind, name: String(asset.name || path.basename(relative)).slice(0, 200), path: relative } };
}

async function createPlan(workspace, project, input) {
  const directory = await checkedProjectDirectory(workspace, project.id);
  if (!Array.isArray(project.shots) || !project.shots.length || project.shots.length > 120) throw new HttpError(400, 'Add between 1 and 120 shots before rendering.');
  const options = optionsFor(input);
  const production = productionFor(project.production, project.brief, !project.production);
  const { width, height, fps } = production;
  const assets = Array.isArray(project.assets) ? project.assets : [];
  validateSelections(project.shots, assets);
  const assembly = assemblyFor(project.assembly, project.shots, assets);
  const sources = new Map();
  const select = async asset => {
    if (!asset) return null;
    if (!sources.has(asset.id)) sources.set(asset.id, await checkedAsset(directory, asset));
    return sources.get(asset.id).public;
  };
  const role = asset => asset.audioRole || asset.capability || (asset.shotId ? 'sfx' : 'music');
  const newest = (kind, shotId, audioRole) => assets.findLast(asset => asset.kind === kind && (asset.shotId || '') === shotId && (!audioRole || role(asset) === audioRole));
  let cursor = 0;
  const warnings = [];
  const seenShots = new Set();
  const shots = [];
  for (const shot of project.shots) {
    safeId(shot.id);
    if (seenShots.has(shot.id)) throw new HttpError(400, 'Shot identifiers must be unique.');
    seenShots.add(shot.id);
    const seconds = Number(shot.duration);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600) throw new HttpError(400, `Shot ${shot.id} has an invalid duration.`);
    const durationInFrames = Math.max(1, Math.round(seconds * fps));
    if (durationInFrames !== seconds * fps) warnings.push(`${shot.id}: duration rounded to ${durationInFrames} frames.`);
    const chosen = assembly?.shots.find(s => s.shotId === shot.id);
    const visual = await select(chosen ? assets.find(a => a.id === chosen.visualId) : shot.selectedVisualId ? assets.find(a => a.id === shot.selectedVisualId) : newest('video', shot.id) || newest('image', shot.id));
    if (!visual) throw new HttpError(400, `Shot ${shot.id} needs an imported image or video before rendering.`);
    const audio = await select(chosen ? assets.find(a => a.id === chosen.sfxId) : newest('audio', shot.id, 'sfx'));
    const voice = await select(chosen ? assets.find(a => a.id === chosen.voiceId) : newest('audio', shot.id, 'voice'));
    const subtitle = String(chosen ? chosen.captionText : shot.subtitle || shot.narration || '').trim().slice(0, 10000);
    const timed = chosen ? chosen.captions : shot.captions;
    const captionAudio = chosen ? chosen.captionsAudioAssetId : shot.captionsAudioAssetId;
    if (timed?.length && captionAudio && captionAudio !== voice?.id) warnings.push(`${shot.id}: 字幕来自另一条配音，请核对采用清单。`);
    if (timed?.some(c => c.endMs > durationInFrames / fps * 1000)) warnings.push(`${shot.id}: 字幕超出镜头时长，将在镜头末尾截断。`);
    shots.push({ id: shot.id, scene: String(shot.scene || shot.id).slice(0, 200), from: cursor, durationInFrames, durationSeconds: durationInFrames / fps, effects: normalizeEffects(shot.effects), visual, audio, voice, captions: timed?.length ? timed.map(c => ({ ...c, endMs: Math.min(c.endMs, durationInFrames / fps * 1000) })).filter(c => c.endMs > c.startMs) : subtitle ? [{ text: subtitle, startMs: 0, endMs: durationInFrames / fps * 1000, timestampMs: null, confidence: null }] : [] });
    cursor += durationInFrames;
  }
  if (cursor > 600 * fps) throw new HttpError(400, 'Local composition is limited to 10 minutes per render.');
  if (Math.abs(cursor / fps - Number(project.brief?.duration || 0)) > 0.1) warnings.push('Storyboard duration differs from the project target. The render follows the storyboard.');
  if (!project.reviews?.assets || project.shots.some(shot => shot.status !== 'approved')) warnings.push('Some storyboard or asset approvals are incomplete. This output is a draft.');
  const backgroundAudio = await select(assembly ? assets.find(a => a.id === assembly.bgmId) : newest('audio', '', 'music'));
  const narrationAudio = await select(assembly ? assets.find(a => a.id === assembly.narrationId) : newest('audio', '', 'voice'));
  if (!assembly) warnings.push('尚未保存成片采用清单，当前按最新素材自动选择。');
  const plan = { projectId: project.id, sourceRevision: project.revision, title: String(project.title || project.id).slice(0, 200), width, height, fps, bitrateMbps: Number(production.bitrateMbps) || 8, durationInFrames: cursor, durationSeconds: cursor / fps, options, shots, backgroundAudio, narrationAudio, warnings, captionTiming: 'Draft captions use storyboard timings; they are not speech-aligned.', audioPolicy: 'Original video audio is muted. Latest project-wide audio loops as BGM; latest shot audio plays once and is trimmed at the shot boundary.', videoPolicy: 'Videos start at frame zero, are trimmed to the shot, and hold their last frame when shorter than the shot.' };
  plan.assembly = assembly;
  return { plan, directory, sources };
}

async function localBrowser() {
  const configured = process.env.WORKFLOW_BROWSER_EXECUTABLE;
  const candidates = configured ? [configured] : [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft/Edge/Application/msedge.exe'),
  ].filter(Boolean);
  for (const filename of candidates) if (await access(filename).then(() => true, () => false)) return filename;
  throw new Error('WORKFLOW_BROWSER_MISSING');
}

function safeRenderError(error) {
  if (error?.message === 'WORKFLOW_BROWSER_MISSING') return 'No local Chrome or Edge was found. Set WORKFLOW_BROWSER_EXECUTABLE to an installed browser and restart the workbench.';
  if (error?.code === 'ENOSPC') return 'Not enough disk space for the render.';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'The local renderer could not launch or write files. Check local browser and folder permissions.';
  if (/timeout|timed out/i.test(error?.message || '')) return 'The local render timed out. Check that the selected media can be played locally, then retry.';
  return 'Local rendering failed. Check that the selected media can be played locally and that the installed Remotion dependencies are available.';
}

async function renderSnapshot({ folder, manifest, update, isProduction }) {
  const [{ bundle }, { getVideoMetadata, renderMedia, selectComposition }] = await Promise.all([import('@remotion/bundler'), import('@remotion/renderer')]);
  const sourceDirectory = path.join(folder, 'source');
  for (const shot of manifest.shots) {
    if (shot.visual.kind !== 'video') continue;
    const metadata = await getVideoMetadata(path.join(sourceDirectory, 'public', shot.visual.src), { logLevel: 'error' });
    if (!(metadata.durationInSeconds > 0)) throw new Error('Invalid video duration.');
    shot.visual.sourceFrames = Math.max(1, Math.floor(metadata.durationInSeconds * manifest.fps));
    if (shot.visual.sourceFrames < shot.durationInFrames) manifest.warnings.push(`${shot.id}: short video holds its final frame for the remaining shot time.`);
  }
  await writeFile(path.join(sourceDirectory, 'Effects.jsx'), effectsSource);
  await writeFile(path.join(sourceDirectory, 'index.jsx'), compositionSource(manifest));
  await writeFile(path.join(folder, 'render-manifest.json'), JSON.stringify(manifest, null, 2));
  const browserExecutable = await localBrowser();
  await update({ phase: 'bundling', progress: 0.02 });
  const serveUrl = await bundle({ entryPoint: path.join(sourceDirectory, 'index.jsx'), publicDir: path.join(sourceDirectory, 'public'), outDir: path.join(folder, 'bundle'), rootDir: path.resolve(here, '..'), enableCaching: false });
  await update({ phase: 'rendering', progress: 0.08, warnings: manifest.warnings });
  const composition = await selectComposition({ serveUrl, id: 'WorkflowVideo', browserExecutable, logLevel: 'error', timeoutInMilliseconds: 60000 });
  await renderMedia({ composition, serveUrl, codec: 'h264', outputLocation: path.join(folder, 'video.mp4'), browserExecutable, concurrency: 2, logLevel: 'error', pixelFormat: 'yuv420p', videoBitrate: `${manifest.bitrateMbps}M`, enforceAudioTrack: true, timeoutInMilliseconds: 60000, isProduction, licenseKey: process.env.REMOTION_LICENSE_KEY || null, onProgress: ({ progress }) => { void update({ progress: Math.min(0.97, 0.08 + progress * 0.89) }).catch(() => {}); } });
}

export function createRenderManager({ workspace, renderImplementation = renderSnapshot, isProduction = true }) {
  const current = new Map();
  const starting = new Set();
  const prepare = async (project, options) => clone((await createPlan(workspace, project, options)).plan);

  async function get(projectId) {
    safeId(projectId);
    if (current.has(projectId)) return clone(current.get(projectId));
    const directory = await checkedProjectDirectory(workspace, projectId);
    let job;
    try { job = JSON.parse(await readFile(path.join(directory, 'out', 'render-state.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (job.projectId !== projectId || !/^render-[a-zA-Z0-9-]+$/.test(job.id || '')) throw new HttpError(400, 'Stored render state is invalid.');
    if (['queued', 'rendering'].includes(job.status)) {
      job = { ...job, status: 'failed', phase: 'failed', error: 'The workbench stopped before this render finished. Start a new render to retry.', updatedAt: new Date().toISOString() };
      await atomic(path.join(directory, 'out', 'render-state.json'), job);
      await atomic(path.join(directory, 'out', job.id, 'job.json'), job);
    }
    current.set(projectId, job);
    return clone(job);
  }

  async function start(project, options = {}) {
    safeId(project.id);
    if (starting.has(project.id)) throw new HttpError(409, 'This project already has an active render.');
    starting.add(project.id);
    let reserved = false;
    let folder;
    try {
      if (['queued', 'rendering'].includes((await get(project.id))?.status)) throw new HttpError(409, 'This project already has an active render.');
      if (pendingRenders >= 8) throw new HttpError(429, 'The local render queue is full. Wait for an active render to finish.');
      pendingRenders++;
      reserved = true;
      const { plan, directory, sources } = await createPlan(workspace, project, options);
      const outDirectory = path.join(directory, 'out');
      await mkdir(outDirectory, { recursive: true });
      if (!within(directory, await realpath(outDirectory))) throw new HttpError(400, 'Render output must stay inside the project.');
      const id = `render-${Date.now()}-${randomUUID().slice(0, 8)}`;
      folder = path.join(outDirectory, id);
      const sourceDirectory = path.join(folder, 'source');
      await mkdir(path.join(sourceDirectory, 'public', 'assets'), { recursive: true });
      const manifest = clone(plan);
      const names = new Map();
      for (const [assetId, source] of sources) {
        const name = `${assetId}${path.extname(source.filename).toLowerCase()}`;
        const src = `assets/${name}`;
        await copyFile(source.filename, path.join(sourceDirectory, 'public', src));
        names.set(assetId, src);
      }
      for (const shot of manifest.shots) {
        shot.visual = { ...shot.visual, src: names.get(shot.visual.id) };
        if (shot.audio) shot.audio = { ...shot.audio, src: names.get(shot.audio.id) };
        if (shot.voice) shot.voice = { ...shot.voice, src: names.get(shot.voice.id) };
      }
      if (manifest.narrationAudio) manifest.narrationAudio = { ...manifest.narrationAudio, src: names.get(manifest.narrationAudio.id) };
      if (manifest.backgroundAudio) manifest.backgroundAudio = { ...manifest.backgroundAudio, src: names.get(manifest.backgroundAudio.id) };
      await writeFile(path.join(sourceDirectory, 'DraftCaptions.jsx'), captionsSource);
      await writeFile(path.join(sourceDirectory, 'Effects.jsx'), effectsSource);
      await writeFile(path.join(sourceDirectory, 'index.jsx'), compositionSource(manifest));
      await writeFile(path.join(sourceDirectory, 'README.md'), renderReadme(manifest));
      await writeFile(path.join(folder, 'render-manifest.json'), JSON.stringify(manifest, null, 2));
      const now = new Date().toISOString();
      let job = { id, projectId: project.id, sourceRevision: project.revision, status: 'queued', phase: 'queued', progress: 0, createdAt: now, updatedAt: now, width: manifest.width, height: manifest.height, fps: manifest.fps, durationInFrames: manifest.durationInFrames, durationSeconds: manifest.durationSeconds, options: manifest.options, warnings: manifest.warnings, files: [] };
      let writes = Promise.resolve();
      let lastWrite = 0;
      const update = async patch => {
        job = { ...job, ...patch, progress: Math.max(job.progress, patch.progress ?? job.progress), updatedAt: new Date().toISOString() };
        if (Object.keys(patch).length === 1 && 'progress' in patch && Date.now() - lastWrite < 800) { current.set(project.id, clone(job)); return; }
        lastWrite = Date.now();
        const snapshot = clone(job);
        writes = writes.catch(() => {}).then(async () => { await atomic(path.join(folder, 'job.json'), snapshot); await atomic(path.join(outDirectory, 'render-state.json'), snapshot); });
        await writes;
        current.set(project.id, clone(job));
      };
      await update({ status: 'queued' });
      const run = async () => {
        try {
          await update({ status: 'rendering', phase: 'preparing', progress: 0.01 });
          await renderImplementation({ folder, manifest, update, isProduction });
          await update({ phase: 'packaging', progress: 0.98 });
          const entries = ['index.jsx', 'DraftCaptions.jsx', 'Effects.jsx', 'README.md'].map(name => ({ name, path: path.join(sourceDirectory, name) }));
          entries.push({ name: 'render-manifest.json', path: path.join(folder, 'render-manifest.json') });
          for (const name of names.values()) entries.push({ name: 'public/' + name, path: path.join(sourceDirectory, 'public', name) });
          await writeZip(path.join(folder, 'remotion-source.zip'), entries);
          const base = `/renders/${project.id}/${id}/`;
          await update({ status: 'done', phase: 'done', progress: 1, videoUrl: base + 'video.mp4', sourceUrl: base + 'remotion-source.zip', manifestUrl: base + 'render-manifest.json', files: ['video.mp4', 'remotion-source.zip', 'render-manifest.json'].map(name => ({ name, url: base + name })) });
        } catch (error) {
          await update({ status: 'failed', phase: 'failed', error: safeRenderError(error) }).catch(() => {});
        } finally { pendingRenders--; }
      };
      const initial = clone(job);
      renderQueue = renderQueue.catch(() => {}).then(run);
      reserved = false;
      return initial;
    } finally { if (reserved) pendingRenders--; starting.delete(project.id); }
  }

  return { prepare, start, get };
}
