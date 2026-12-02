import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, rename, readdir, stat, copyFile, unlink, open } from 'node:fs/promises';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError, callProvider, promptsFor } from './lib/provider.mjs';
import { profilesFor, configFor } from './lib/media-profiles.mjs';
import { createVolcengineCatalog } from './lib/volcengine-models.mjs';
import { createMediaJobs, detectedFile } from './lib/media-jobs.mjs';
import { createRenderManager } from './lib/render.mjs';
import { assemblyFor } from './lib/assembly.mjs';
import { describeJimengMcp } from './lib/jimeng-mcp.mjs';
import { createMemberCatalog } from './lib/jimeng-member.mjs';
import { inspectConnector, connectorProtocols } from './lib/mcp-connectors.mjs';
import { checkKling } from './lib/kling-api.mjs';
import { writeZip } from './lib/zip.mjs';
import { createSkillLibrary } from './lib/skill-library.mjs';
import { productionFor, workflowFor, workflowCatalog, validateSelections, assertAssetUnlocked, captionsFor } from './lib/workflow.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const statusValues = ['todo', 'working', 'review', 'approved'];
// Keep the original storyboard contract while accepting the workflow document's
// identity, first-frame, tool and audio metadata.
const shotFields = ['scene', 'narration', 'visual', 'action', 'camera', 'transition', 'imagePrompt', 'videoPrompt', 'soundPrompt', 'subtitle', 'subjectRef', 'shotSize', 'firstFramePrompt', 'negativePrompt', 'tool', 'audio'];
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.zip': 'application/zip' };
const text = (value, max = 10000) => typeof value === 'string' ? value.slice(0, max) : '';
const safeId = value => { if (!idPattern.test(value || '')) throw new HttpError(400, 'Invalid identifier.'); return value; };
const numberIn = (value, min, max, name) => { const n = Number(value); if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} must be between ${min} and ${max}.`); return n; };
const exists = async filename => stat(filename).then(() => true, () => false);
const atomic = async (filename, data) => { await mkdir(path.dirname(filename), { recursive: true }); const temp = filename + '.' + randomUUID() + '.tmp'; await writeFile(temp, data, { mode: 0o600 }); await rename(temp, filename); };
const readJson = async (filename, fallback) => { try { return JSON.parse(await readFile(filename, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } };
const touch = project => ({ ...project, revision: project.revision + 1, updatedAt: new Date().toISOString() });
const creationDraftsFor = input => ({ home: text(input?.home, 20000), image: text(input?.image, 20000), video: text(input?.video, 20000), mode: input?.mode === 'video' ? 'video' : 'image', selections: Object.fromEntries(['image', 'video', 'action', 'effects'].filter(k => input?.selections?.[k]).map(k => [k, { profileId: text(input.selections[k].profileId, 80), model: text(input.selections[k].model, 200) }])) });

function briefFor(input) {
  const count = numberIn(input.shotCount ?? 5, 1, 120, 'Shot count');
  if (!Number.isInteger(count)) throw new HttpError(400, 'Shot count must be an integer.');
  return { idea: text(input.idea, 20000), duration: numberIn(input.duration ?? 30, 3, 600, 'Duration'), aspectRatio: ['9:16', '16:9', '1:1', '4:3', '3:4'].includes(input.aspectRatio) ? input.aspectRatio : '9:16', style: text(input.style, 3000), audience: text(input.audience, 3000), shotCount: count };
}

function shotsFor(input) {
  if (!Array.isArray(input) || input.length > 120) throw new HttpError(400, 'Shots must be an array with at most 120 entries.');
  const ids = new Set();
  return input.map((shot, index) => {
    if (!shot || typeof shot !== 'object') throw new HttpError(400, 'Invalid shot.');
    const id = safeId(shot.id || `shot-${String(index + 1).padStart(2, '0')}`);
    if (ids.has(id)) throw new HttpError(400, 'Shot identifiers must be unique.');
    ids.add(id);
    const fields = Object.fromEntries(shotFields.map(key => [key, text(shot[key])]));
    if (!fields.scene.trim() || fields.scene === '未命名镜头') fields.scene = `镜头${index + 1}`;
    for (const key of ['audio', 'subjectRef']) {
      let value = shot[key];
      if (typeof value === 'string' && /^[\[{]/.test(value.trim())) {
        try { value = JSON.parse(value); } catch { }
      }
      if (key === 'audio' && value && typeof value === 'object' && !Array.isArray(value)) {
        fields.audio = Object.fromEntries(Object.entries(value).filter(([name]) => ['sfx', 'bgm', 'voice'].includes(name)).map(([name, item]) => [name, item === null ? null : text(item)]));
      }
      if (key === 'subjectRef' && Array.isArray(value)) fields.subjectRef = value.slice(0, 20).map(item => text(item, 1000));
    }
    if (Array.isArray(shot.effects)) {
      const types = ['flash', 'shake', 'grain', 'glitch', 'lightleak', 'particles'];
      const num = (value, min, max, fallback) => { const n = Number(value); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
      fields.effects = shot.effects.slice(0, 8).map(item => {
        if (!item || typeof item !== 'object' || !types.includes(item.type)) return null;
        return { type: item.type, at: num(item.at, 0, 600, 0), duration: num(item.duration, 0.05, 10, 0.4), intensity: num(item.intensity, 0, 1, 0.6) };
      }).filter(Boolean);
    }
    if (!fields.imagePrompt && fields.firstFramePrompt) fields.imagePrompt = fields.firstFramePrompt;
    for (const key of ['subjectAssetId', 'firstFrameAssetId', 'selectedVisualId']) fields[key] = text(shot[key], 80);
    if (shot.captions) fields.captions = captionsFor(shot.captions);
    if (shot.captionsJobId) fields.captionsJobId = safeId(shot.captionsJobId);
    if (shot.captionsAudioAssetId) fields.captionsAudioAssetId = safeId(shot.captionsAudioAssetId);
    return { id, ...fields, duration: numberIn(shot.duration, 0.01, 600, 'Shot duration'), status: statusValues.includes(shot.status) ? shot.status : 'todo', assetPaths: Array.isArray(shot.assetPaths) ? shot.assetPaths.slice(0, 20).map(p => text(p, 500)) : [] };
  });
}

async function bodyJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Expected application/json.');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 2 * 1024 * 1024) throw new HttpError(413, 'Request is too large.'); chunks.push(chunk); }
  try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; }
  catch { throw new HttpError(400, 'Invalid JSON request.'); }
}

async function serveFile(req, res, filename, download = false) {
  let info;
  try { info = await stat(filename); } catch { throw new HttpError(404, 'File not found.'); }
  if (!info.isFile()) throw new HttpError(404, 'File not found.');
  const headers = { 'Content-Type': mimeTypes[path.extname(filename).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': info.size };
  if (['.html', '.js', '.css'].includes(path.extname(filename).toLowerCase())) headers['Cache-Control'] = 'no-store';
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filename))}`;
  let start = 0; let end = info.size - 1; let status = 200;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
    if (!match[1]) start = Math.max(0, info.size - Number(match[2]));
    else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
    if (start >= info.size || start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
    status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`; headers['Content-Length'] = end - start + 1;
  }
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || info.size === 0) { res.end(); return; }
  const stream = createReadStream(filename, { start, end });
  stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
}

const srtTime = seconds => { const value = Math.round(seconds * 1000); return `${String(Math.floor(value / 3600000)).padStart(2, '0')}:${String(Math.floor(value / 60000) % 60).padStart(2, '0')}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')},${String(value % 1000).padStart(3, '0')}`; };
const csvCell = value => { const s = String(value ?? ''); return '"' + (/^[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'; };

export async function createServer({ workspace = path.resolve(here, '../..'), publicDir = path.join(here, 'public'), renderIsProduction = true, officialModelQuery } = {}) {
  workspace = path.resolve(workspace);
  const workflowDir = path.join(workspace, 'workflow');
  const projectsDir = path.join(workspace, 'projects');
  const configPath = path.join(workflowDir, 'local-config.json');
  const keyPath = path.join(workflowDir, '.env.local');
  await mkdir(workflowDir, { recursive: true }); await mkdir(projectsDir, { recursive: true });
  const token = randomBytes(32).toString('hex');
  let queue = Promise.resolve();
  const locked = action => { const next = queue.then(action); queue = next.catch(() => {}); return next; };
  const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  const projectDir = id => path.join(projectsDir, safeId(id));
  const projectFile = id => path.join(projectDir(id), 'workflow-project.json');
  const loadProject = async id => { const value = await readJson(projectFile(id), null); if (!value) throw new HttpError(404, 'Project not found.'); return { ...value, shots: value.shots.map((s, i) => ({ ...s, scene: !s.scene?.trim() || s.scene === '未命名镜头' ? `镜头${i + 1}` : s.scene })), production: productionFor(value.production, value.brief, !value.production), workflow: workflowFor(value.workflow) }; };
  const saveProject = async project => atomic(projectFile(project.id), JSON.stringify(project, null, 2));
  const loadConfig = async () => configFor(await readJson(configPath, { profiles: [], activeProfileId: '' }));
  const keyName = id => `WORKFLOW_KEY_${Buffer.from(id).toString('hex').toUpperCase()}`;
  const loadKeys = async () => {
    let source;
    try { source = await readFile(keyPath, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
    const values = {};
    for (const line of source.split(/\r?\n/)) { const match = /^(WORKFLOW_KEY_[A-F0-9]+)=(.*)$/.exec(line); if (match) { try { values[match[1]] = JSON.parse(match[2]); } catch { /* Ignore malformed entries without exposing their contents. */ } } }
    return values;
  };
  const officialModels = createVolcengineCatalog({ workflowDir, atomic, readJson, locked, query: officialModelQuery });
  const memberCatalog = createMemberCatalog({ readJson, atomic, filename: path.join(workflowDir, 'jimeng-member-models.json') });
  const publicConfig = async () => {
    const config = await loadConfig(); const keys = await loadKeys();
    const profiles = await Promise.all(config.profiles.map(async p => {
      const profile = { ...p, hasKey: Boolean(keys[keyName(p.id)]) };
      if (p.protocol === 'jimeng-mcp' && !p.model) {
        // The local Jimeng adapter reads ARK_MODEL, then its adjacent config.json.
        try {
          const local = await readJson(path.join(path.dirname(p.mcpScript), 'config.json'), {});
          const model = process.env.ARK_MODEL || local.model;
          if (typeof model === 'string' && model.length <= 200 && !/[\r\n\0]/.test(model)) profile.defaultModel = model;
        } catch { /* Missing optional metadata must not prevent opening the workspace. */ }
      }
      return profile;
    }));
    return { ...config, profiles, officialModels: await officialModels.publicState() };
  };
  const mediaJobs = createMediaJobs({ projectDir, loadProject, saveProject, loadConfig, validateModel: (profile, model) => officialModels.validate(profile, model), getKey: async id => (await loadKeys())[keyName(id)] || '', locked, atomic, readJson });
  const renders = createRenderManager({ workspace, isProduction: renderIsProduction });
  const listProjects = async () => {
    const entries = await readdir(projectsDir, { withFileTypes: true }); const result = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      const project = await readJson(path.join(projectsDir, entry.name, 'workflow-project.json'), null);
      if (project && project.id === entry.name) result.push({ id: project.id, title: project.title, updatedAt: project.updatedAt });
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  };

  async function exportProject(project) {
    const version = `export-${Date.now()}-${randomBytes(3).toString('hex')}`;
    const folder = path.join(projectDir(project.id), 'out', version);
    await mkdir(folder, { recursive: true });
    const entries = []; const files = [];
    const baseUrl = `/exports/${project.id}/${version}/`;
    const add = async (name, value) => {
      const filename = path.join(folder, name); await mkdir(path.dirname(filename), { recursive: true });
      const buffer = Buffer.from(value); await writeFile(filename, buffer);
      entries.push({ name, buffer }); files.push({ name, url: baseUrl + name.split('/').map(encodeURIComponent).join('/') });
    };
    const timings = []; let cursor = 0;
    for (const shot of project.shots) { timings.push({ ...shot, start: cursor, end: cursor + shot.duration }); cursor += shot.duration; }
    const assets = project.assets.map(asset => ({ ...asset, path: `assets/${path.basename(asset.path)}`, url: undefined }));
    await add('workflow.json', JSON.stringify({ version: '1.2', production: project.production, workflow: project.workflow }, null, 2));
    await add('cost-ledger.json', JSON.stringify(await mediaJobs.costs(project.id), null, 2));
    if (project.assembly) await add('assembly.json', JSON.stringify(project.assembly, null, 2));
    await add('brief.md', `# ${project.title}\n\n${project.brief.idea}\n\n- Target duration: ${project.brief.duration}s\n- Actual storyboard duration: ${cursor}s\n- Aspect ratio: ${project.brief.aspectRatio}\n- Style: ${project.brief.style}\n- Audience: ${project.brief.audience}\n`);
    await add('script/script.md', project.script || '# Script\n\nNot yet written.\n');
    await add('storyboard/storyboard.json', JSON.stringify({ title: project.title, brief: project.brief, production: project.production, workflowVersion: project.workflowVersion || '1.2', shots: timings, assets }, null, 2));
    await add('storyboard/storyboard.md', `# ${project.title}\n\n` + timings.map(s => `## ${s.id}: ${s.scene}\n\n- Start: ${s.start}s\n- End: ${s.end}s\n- Duration: ${s.duration}s\n- Status: ${s.status}\n- Narration: ${s.narration}\n- Subtitle: ${s.subtitle}\n- Visual: ${s.visual}\n- Action: ${s.action}\n- Camera: ${s.camera}\n- Transition: ${s.transition}\n- Assets: ${assets.filter(a => a.shotId === s.id).map(a => a.path).join(', ') || '(missing)'}\n`).join('\n'));
    await add('prompts.md', `# Generation prompts\n\n` + project.shots.map(s => `## ${s.id}\n\n### Image\n${s.imagePrompt}\n\n### Video\n${s.videoPrompt}\n\n### Sound\n${s.soundPrompt}\n`).join('\n'));
    const headers = ['id', 'scene', 'start', 'end', 'duration', 'narration', 'subtitle', 'visual', 'transition', 'status'];
    await add('shot-list.csv', '\ufeff' + [headers, ...timings.map(s => headers.map(key => s[key]))].map(row => row.map(csvCell).join(',')).join('\r\n'));
    let captionIndex = 0;
    await add('captions/captions.json', JSON.stringify(timings.flatMap(s => (s.captions?.length ? s.captions : s.subtitle || s.narration ? [{ text: s.subtitle || s.narration, startMs: 0, endMs: s.duration * 1000 }] : []).map(c => ({ ...c, startMs: c.startMs + s.start * 1000, endMs: c.endMs + s.start * 1000, timestampMs: null, confidence: null }))), null, 2));
    const timelineCaptions = timings.flatMap(s => (s.captions || []).map(c => ({ ...c, startMs: c.startMs + s.start * 1000, endMs: c.endMs + s.start * 1000 })));
    if (timelineCaptions.length) await add('captions/imported.srt', timelineCaptions.map((c, i) => `${i + 1}\n${srtTime(c.startMs / 1000)} --> ${srtTime(c.endMs / 1000)}\n${c.text}\n`).join('\n'));
    await add('captions/narration-draft.srt', timings.filter(s => s.subtitle || s.narration).map(s => `${++captionIndex}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.subtitle || s.narration}\n`).join('\n'));
    const config = await loadConfig();
    const renderJob = await renders.get(project.id);
    await add('edit-manifest.json', JSON.stringify({ title: project.title, brief: project.brief, shots: timings, assets, reviews: project.reviews, exportedAt: new Date().toISOString(), captionTiming: 'DRAFT: shot timings only; not aligned to recorded speech.', rendering: renderJob ? { id: renderJob.id, status: renderJob.status, sourceRevision: renderJob.sourceRevision, matchesProject: renderJob.sourceRevision === project.revision, note: 'Render outputs are downloaded separately from the workbench.' } : { status: 'not-started' }, apiProfiles: config.profiles.map(({ id, name, model, protocol, capability }) => ({ id, name, model, protocol, capability })) }, null, 2));
    const issues = [];
    for (const [stage, approved] of Object.entries(project.reviews)) if (!approved) issues.push(`${stage}: awaiting review`);
    if (Math.abs(cursor - project.brief.duration) > 0.1) issues.push(`Duration differs: target ${project.brief.duration}s, storyboard ${cursor}s`);
    for (const shot of project.shots) {
      if (shot.status !== 'approved') issues.push(`${shot.id}: ${shot.status}`);
      if (!project.assets.some(a => a.shotId === shot.id && ['video', 'image'].includes(a.kind))) issues.push(`${shot.id}: no visual asset`);
    }
    await add('review.md', `# Production review\n\n${issues.length ? issues.map(issue => `- [ ] ${issue}`).join('\n') : '- [x] All workbench review flags complete.'}\n\nThe SRT file uses planned shot timings and requires alignment to real speech.\nThis package contains source material, not a rendered final video.\n`);
    for (const asset of project.assets) {
      const name = `assets/${path.basename(asset.path)}`; const filename = path.join(folder, name);
      await mkdir(path.dirname(filename), { recursive: true }); await copyFile(path.join(projectDir(project.id), asset.path), filename);
      entries.push({ name, path: filename });
    }
    const zipName = `${project.id}.zip`; await writeZip(path.join(folder, zipName), entries);
    files.unshift({ name: zipName, url: baseUrl + zipName });
    return { files, folder, zipUrl: baseUrl + zipName };
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const host = req.headers.host || '';
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) throw new HttpError(403, 'Only localhost access is allowed.');
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) throw new HttpError(403, 'Cross-origin requests are not allowed.');
      const url = new URL(req.url, `http://${host}`);
      const parts = url.pathname.split('/').filter(Boolean).map(part => decodeURIComponent(part));
      if (parts.some(part => part === '.' || part === '..' || /[\\/\0]/.test(part))) throw new HttpError(400, 'Invalid path.');
      if (!['GET', 'HEAD'].includes(req.method)) {
        const provided = Buffer.from(String(req.headers['x-workflow-token'] || ''));
        const expected = Buffer.from(token);
        if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) throw new HttpError(403, 'Reload the workbench before saving.');
      }
      if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
        const reference = {};
        if (await exists(path.join(workspace, '镰刀女孩.png'))) reference.imageUrl = '/reference/image';
        if (await exists(path.join(workspace, '镰刀女孩.mp4'))) reference.videoUrl = '/reference/video';
        json(res, { token, config: await publicConfig(), projects: await listProjects(), reference }); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/official-models') { json(res, await officialModels.publicState()); return; }
      if (req.method === 'PUT' && url.pathname === '/api/official-models') { json(res, await officialModels.update(await bodyJson(req))); return; }
      if (req.method === 'POST' && url.pathname === '/api/official-models/sync') { json(res, await officialModels.sync()); return; }
      if (req.method === 'POST' && parts.length === 4 && parts[0] === 'api' && parts[1] === 'jimeng-member') {
        const profile = (await loadConfig()).profiles.find(p => p.id === safeId(parts[2]) && p.protocol === 'jimeng-member');
        if (!profile) throw new HttpError(404, '即梦会员配置不存在。');
        const action = parts[3];
        if (!['state', 'sync', 'login'].includes(action)) throw new HttpError(404, 'Unknown Jimeng operation.');
        json(res, action === 'sync' ? await locked(() => memberCatalog.sync(profile)) : await memberCatalog[action](profile)); return;
      }
      if (req.method === 'GET' && url.pathname === '/api/workflow-catalog') { json(res, await workflowCatalog(workspace)); return; }
      if (parts[0] === 'api' && parts[1] === 'skills') {
        const library = createSkillLibrary({ workspace, atomic, readJson });
        if (parts.length === 2 && req.method === 'GET') { json(res, await library.list()); return; }
        if (parts.length === 2 && req.method === 'POST') { const input = await bodyJson(req); json(res, await locked(() => library.save(input)), 201); return; }
        if (parts.length === 3 && req.method === 'DELETE') { await locked(() => library.remove(safeId(parts[2]))); json(res, { removed: true }); return; }
      }
      if (req.method === 'PUT' && url.pathname === '/api/config') {
        const input = await bodyJson(req);
        const config = await locked(async () => {
          const profiles = profilesFor(input.profiles); const keys = await loadKeys(); const nextKeys = {};
          for (let index = 0; index < profiles.length; index++) {
            const profile = profiles[index]; const raw = input.profiles[index]; const name = keyName(profile.id);
            let key = raw.clearKey ? '' : keys[name] || '';
            if (raw.apiKey && !raw.clearKey) { key = text(raw.apiKey, 10000).trim(); if (/[\r\n]/.test(key)) throw new HttpError(400, 'API keys cannot contain newlines.'); }
            if (key && (JSON.stringify(profile).includes(key))) throw new HttpError(400, 'A credential was found outside the API key field.');
            if (key) nextKeys[name] = key;
          }
          const nextConfig = configFor({ ...input, profiles });
          await atomic(keyPath, '# Local API credentials. Do not share or commit.\n' + Object.entries(nextKeys).map(([name, key]) => `${name}=${JSON.stringify(key)}`).join('\n') + '\n');
          await atomic(configPath, JSON.stringify(nextConfig, null, 2));
          return publicConfig();
        }); json(res, config); return;
      }
      if (req.method === 'POST' && parts.length === 5 && parts[0] === 'api' && parts[1] === 'config' && parts[2] === 'profiles' && parts[4] === 'check') {
        const id = safeId(parts[3]);
        const credentials = await locked(async () => {
          const profile = (await loadConfig()).profiles.find(p => p.id === id);
          if (!profile || !['jimeng-mcp', 'jimeng-member', 'kling-api', ...connectorProtocols].includes(profile.protocol)) throw new HttpError(400, 'Choose a saved provider profile.');
          return { profile, apiKey: (await loadKeys())[keyName(id)] || '' };
        });
        if (credentials.profile.protocol === 'kling-api') { json(res, await checkKling(credentials.profile, credentials.apiKey)); return; }
        try { json(res, ['jimeng-mcp', 'jimeng-member'].includes(credentials.profile.protocol) ? await describeJimengMcp(credentials) : await inspectConnector(credentials.profile, credentials.apiKey)); }
        catch { throw new HttpError(502, 'MCP connection failed. Check the saved script path and local process permissions.'); }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/projects') {
        const input = await bodyJson(req);
        const project = await locked(async () => {
          const brief = briefFor(input.brief || input); const id = `project-${Date.now()}-${randomBytes(3).toString('hex')}`;
          const duration = Math.floor((brief.duration / brief.shotCount) * 100) / 100;
          const shots = shotsFor(Array.from({ length: brief.shotCount }, (_, index) => ({ id: `shot-${String(index + 1).padStart(2, '0')}`, duration: index === brief.shotCount - 1 ? Math.round((brief.duration - duration * index) * 100) / 100 : duration })));
          const next = { id, title: text(input.title || 'Untitled project', 200), brief, workflowVersion: '1.2', production: productionFor(input.production, brief), workflow: workflowFor(), script: '', shots, assets: [], reviews: { script: false, storyboard: false, assets: false }, revision: 1, updatedAt: new Date().toISOString() };
          next.creationDrafts = creationDraftsFor();
          for (const directory of ['script', 'storyboard', 'assets', 'audio', 'captions', 'src', 'out']) await mkdir(path.join(projectDir(id), directory), { recursive: true });
          await saveProject(next); return next;
        }); json(res, project, 201); return;
      }
      if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
        const id = safeId(parts[2]);
        if (parts.length === 3 && req.method === 'GET') { json(res, await loadProject(id)); return; }
        if (parts.length === 3 && req.method === 'PUT') {
          const input = await bodyJson(req);
          const result = await locked(async () => {
            const current = await loadProject(id);
            if (input.id !== undefined && input.id !== id) throw new HttpError(400, 'Project identifier does not match the destination.');
            if (input.revision !== current.revision) throw new HttpError(409, 'Project changed elsewhere. Reload it before saving.');
            const brief = briefFor(input.brief || current.brief); const script = text(input.script, 100000); const shots = shotsFor(input.shots ?? current.shots);
            const production = productionFor(input.production || current.production, brief);
            const workflow = workflowFor(input.workflow || current.workflow);
            validateSelections(shots, current.assets);
            const shotSetChanged = JSON.stringify(shots.map(s => s.id)) !== JSON.stringify(current.shots.map(s => s.id));
            const assembly = shotSetChanged ? null : assemblyFor(input.assembly === undefined ? current.assembly : input.assembly, shots, current.assets);
            const briefChanged = JSON.stringify(brief) !== JSON.stringify(current.brief);
            const scriptChanged = briefChanged || script !== current.script;
            const shotsChanged = JSON.stringify(shots.map(({ status, ...shot }) => shot)) !== JSON.stringify(current.shots.map(({ status, ...shot }) => shot));
            const statusChanged = JSON.stringify(shots.map(s => s.status)) !== JSON.stringify(current.shots.map(s => s.status));
            const reviews = { script: Boolean(input.reviews?.script), storyboard: Boolean(input.reviews?.storyboard), assets: Boolean(input.reviews?.assets) };
            if (scriptChanged) reviews.script = reviews.storyboard = reviews.assets = false;
            if (shotsChanged) reviews.storyboard = reviews.assets = false;
            if (statusChanged) reviews.assets = false;
            // 审核是可选的：没有内容也可以标记通过，允许跳过整步。
            const next = touch({ ...current, title: text(input.title || current.title, 200), brief, production, workflow, workflowVersion: '1.2', script, shots, reviews, assets: current.assets.map(a => ({ ...a, shotId: shots.some(s => s.id === a.shotId) ? a.shotId : '' })) });
            next.creationDrafts = creationDraftsFor(input.creationDrafts ?? current.creationDrafts);
            next.assembly = assembly;
            if (JSON.stringify(assembly) !== JSON.stringify(current.assembly || null)) next.reviews.assets = false;
            await saveProject(next); return next;
          }); json(res, result); return;
        }
        if (parts[3] === 'prompts' && parts.length === 4 && req.method === 'GET') { json(res, promptsFor(await loadProject(id))); return; }
        if (parts[3] === 'captions' && parts.length === 4 && req.method === 'POST') {
          const input = await bodyJson(req);
          const { parseSrt } = await import('@remotion/captions');
          let captions;
          try { captions = captionsFor(parseSrt({ input: text(input.srt, 500000) }).captions); }
          catch { throw new HttpError(400, '字幕不是有效的 SRT 格式。'); }
          if (!captions.length) throw new HttpError(400, '字幕内容为空。');
          const project = await locked(async () => {
            const current = await loadProject(id);
            if (input.revision !== current.revision) throw new HttpError(409, 'Project changed elsewhere. Reload it before saving.');
            const shot = current.shots.find(s => s.id === input.shotId);
            if (!shot || captions.some(c => c.endMs > shot.duration * 1000)) throw new HttpError(400, '字幕时间超出镜头范围。');
            const next = touch({ ...current, shots: current.shots.map(s => s === shot ? { ...s, captions, captionsJobId: '', captionsAudioAssetId: '' } : s), reviews: { ...current.reviews, assets: false } });
            await saveProject(next); return next;
          }); json(res, project); return;
        }
        if (parts[3] === 'render' && parts.length === 4 && req.method === 'GET') { await loadProject(id); json(res, { job: await renders.get(id) }); return; }
        if (parts[3] === 'render' && parts.length === 5 && parts[4] === 'prepare' && req.method === 'POST') {
          const options = await bodyJson(req);
          const plan = await locked(async () => renders.prepare(await loadProject(id), options)); json(res, { plan }); return;
        }
        if (parts[3] === 'render' && parts.length === 4 && req.method === 'POST') {
          const options = await bodyJson(req);
          const job = await locked(async () => {
            const project = await loadProject(id);
            if (options.revision !== undefined && options.revision !== project.revision) throw new HttpError(409, 'Project changed elsewhere. Reload it before saving.');
            if (options.requireAssembly && !project.assembly) throw new HttpError(400, '请先保存成片采用清单。');
            return renders.start(project, options);
          }); json(res, { job }, 202); return;
        }
        if (parts[3] === 'jobs' && parts.length === 4 && req.method === 'GET') { json(res, { jobs: await mediaJobs.list(id) }); return; }
        if (parts[3] === 'costs' && parts.length === 4 && req.method === 'GET') { json(res, await mediaJobs.costs(id)); return; }
        if (parts[3] === 'costs' && parts.length === 5 && req.method === 'PATCH') { json(res, await mediaJobs.reconcile(id, safeId(parts[4]), await bodyJson(req))); return; }
        if (parts[3] === 'estimate' && parts.length === 4 && req.method === 'POST') { json(res, await mediaJobs.estimate(id, await bodyJson(req))); return; }
        if (parts[3] === 'jobs' && parts.length === 5 && req.method === 'DELETE') { json(res, await mediaJobs.remove(id, safeId(parts[4]))); return; }
        const background = req.headers.prefer === 'respond-async';
        if (parts[3] === 'jobs' && parts.length === 4 && req.method === 'POST') { json(res, { job: await mediaJobs.submit(id, await bodyJson(req), { background }) }, background ? 202 : 201); return; }
        if (parts[3] === 'jobs' && parts.length === 6 && req.method === 'POST' && parts[5] === 'approve') { json(res, { job: await mediaJobs.approve(id, safeId(parts[4]), await bodyJson(req), { background }) }, background ? 202 : 200); return; }
        if (parts[3] === 'jobs' && parts.length === 6 && req.method === 'POST' && parts[5] === 'poll') { json(res, { job: await mediaJobs.poll(id, safeId(parts[4]), { background }) }, background ? 202 : 200); return; }
        if (parts[3] === 'jobs' && parts.length === 6 && req.method === 'POST' && parts[5] === 'import') { json(res, await mediaJobs.adopt(id, safeId(parts[4]))); return; }
        if (parts[3] === 'jobs' && parts.length === 6 && req.method === 'POST' && parts[5] === 'captions') { json(res, await mediaJobs.resumeCaptions(id, safeId(parts[4]))); return; }
        if (parts[3] === 'generate' && parts.length === 4 && req.method === 'POST') {
          const input = await bodyJson(req); const project = await loadProject(id);
          if (!['script', 'storyboard'].includes(input.stage)) throw new HttpError(400, 'Unknown generation stage.');
          const config = await loadConfig(); const profile = config.profiles.find(p => p.id === (input.profileId || config.activeProfileId));
          if (!profile || profile.capability !== 'text') throw new HttpError(400, 'Choose a text API profile first.');
          const keys = await loadKeys(); const prompt = text(input.prompt, 200000) || promptsFor(project)[input.stage];
          const output = await callProvider(profile, keys[keyName(profile.id)] || '', prompt);
          json(res, { text: output }); return;
        }
        if (parts[3] === 'assets' && parts.length === 4 && req.method === 'POST') {
          const kind = url.searchParams.get('kind'); const shotId = url.searchParams.get('shotId') || '';
          const capability = url.searchParams.get('capability') || '';
          if (!['image', 'video', 'audio'].includes(kind)) throw new HttpError(400, 'Invalid asset kind.');
          if (capability && capability !== 'model3d') throw new HttpError(400, 'Invalid asset capability.');
          const current = await loadProject(id); if (shotId && !current.shots.some(s => s.id === shotId)) throw new HttpError(400, 'Shot not found.');
          if (Number(req.headers['content-length'] || 0) > 150 * 1024 * 1024) throw new HttpError(413, 'Maximum asset size is 150 MB.');
          const assetId = randomUUID(); const temporary = path.join(projectDir(id), 'assets', assetId + '.upload');
          const handle = await open(temporary, 'wx'); let length = 0; let head = Buffer.alloc(0);
          try {
            for await (const chunk of req) { length += chunk.length; if (length > 150 * 1024 * 1024) throw new HttpError(413, 'Maximum asset size is 150 MB.'); if (head.length < 32) head = Buffer.concat([head, chunk.subarray(0, 32 - head.length)]); await handle.write(chunk); }
            await handle.close();
            const type = detectedFile(head); if (type.kind !== kind) throw new HttpError(415, 'File content does not match the chosen media kind.');
            const givenMime = (req.headers['content-type'] || '').split(';')[0];
            if (givenMime && givenMime !== 'application/octet-stream' && givenMime !== type.mime && !(givenMime === 'audio/x-wav' && type.ext === '.wav') && !(givenMime === 'audio/mp3' && type.ext === '.mp3')) throw new HttpError(415, 'File content does not match its MIME type.');
            const relative = `assets/${assetId}${type.ext}`; await rename(temporary, path.join(projectDir(id), relative));
            const result = await locked(async () => {
              const latest = await loadProject(id);
              const asset = { id: assetId, name: text(path.basename(url.searchParams.get('name') || `asset${type.ext}`), 200), kind, shotId: latest.shots.some(s => s.id === shotId) ? shotId : '', path: relative, url: `/media/${id}/${assetId}`, size: length, ...(capability ? { capability } : {}) };
              const next = touch({ ...latest, assets: [...latest.assets, asset], reviews: { ...latest.reviews, assets: false } }); await saveProject(next); return next;
            }); json(res, result, 201); return;
          } catch (error) { await handle.close().catch(() => {}); await unlink(temporary).catch(() => {}); throw error; }
        }
        if (parts[3] === 'assets' && parts.length === 5 && req.method === 'PATCH') {
          const assetId = safeId(parts[4]); const input = await bodyJson(req);
          const result = await locked(async () => {
            const current = await loadProject(id);
            if (input.revision !== current.revision) throw new HttpError(409, 'Project changed elsewhere. Reload it before saving.');
            if (!current.assets.some(asset => asset.id === assetId)) throw new HttpError(404, 'Asset not found.');
            const asset = current.assets.find(a => a.id === assetId);
            const shotId = input.shotId === undefined ? asset.shotId : input.shotId;
            if (typeof shotId !== 'string' || (shotId !== '' && !current.shots.some(shot => shot.id === shotId))) throw new HttpError(400, 'Shot not found.');
            if (asset.shotId !== shotId) assertAssetUnlocked(current, assetId);
            if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 200 || /[\u0000-\u001f\u007f]/.test(input.name))) throw new HttpError(400, '素材名称须为 1 至 200 个字符，不能包含控制字符。');
            if (input.name === undefined && input.shotId === undefined && input.audioRole === undefined) throw new HttpError(400, 'No asset changes provided.');
            if (input.audioRole && !['voice', 'music', 'sfx'].includes(input.audioRole)) throw new HttpError(400, 'Invalid audio role.');
            if (input.audioRole && input.audioRole !== (asset.audioRole || asset.capability || (asset.shotId ? 'sfx' : 'music'))) assertAssetUnlocked(current, assetId);
            const next = touch({ ...current, assets: current.assets.map(asset => asset.id === assetId ? { ...asset, shotId, ...(input.name !== undefined ? { name: input.name.trim(), ...(asset.title !== undefined ? { title: input.name.trim() } : {}) } : {}), ...(asset.kind === 'audio' && input.audioRole ? { audioRole: input.audioRole } : {}) } : asset), reviews: input.shotId !== undefined || input.audioRole !== undefined ? { ...current.reviews, assets: false } : current.reviews });
            await saveProject(next); return next;
          }); json(res, result); return;
        }
        if (parts[3] === 'assets' && parts.length === 5 && req.method === 'DELETE') {
          const assetId = safeId(parts[4]);
          const result = await locked(async () => { const current = await loadProject(id); const asset = current.assets.find(a => a.id === assetId); if (!asset) throw new HttpError(404, 'Asset not found.'); assertAssetUnlocked(current, assetId); const next = touch({ ...current, assets: current.assets.filter(a => a.id !== assetId), reviews: { ...current.reviews, assets: false } }); await saveProject(next); await unlink(path.join(projectDir(id), asset.path)).catch(() => {}); return next; });
          json(res, result); return;
        }
        if (parts[3] === 'export' && parts.length === 4 && req.method === 'POST') { const result = await locked(async () => exportProject(await loadProject(id))); json(res, result); return; }
      }
      if (['GET', 'HEAD'].includes(req.method) && parts[0] === 'renders' && parts.length === 4) {
        const id = safeId(parts[1]); const renderId = safeId(parts[2]); const name = parts[3];
        if (!/^render-\d+-[a-f0-9]{8}$/.test(renderId) || !['video.mp4', 'remotion-source.zip', 'render-manifest.json'].includes(name)) throw new HttpError(404, 'Render file not found.');
        await loadProject(id);
        await serveFile(req, res, path.join(projectDir(id), 'out', renderId, name), name.endsWith('.zip')); return;
      }
      if (['GET', 'HEAD'].includes(req.method) && parts[0] === 'media' && parts.length === 3) {
        const project = await loadProject(safeId(parts[1])); const asset = project.assets.find(a => a.id === safeId(parts[2]));
        if (!asset) throw new HttpError(404, 'Asset not found.'); await serveFile(req, res, path.join(projectDir(project.id), asset.path)); return;
      }
      if (['GET', 'HEAD'].includes(req.method) && parts[0] === 'reference' && parts.length === 2) {
        const name = { image: '镰刀女孩.png', video: '镰刀女孩.mp4' }[parts[1]];
        if (!name) throw new HttpError(404, 'Reference not found.'); await serveFile(req, res, path.join(workspace, name)); return;
      }
      if (['GET', 'HEAD'].includes(req.method) && url.pathname === '/reference-image') { await serveFile(req, res, path.join(workspace, '镰刀女孩.png')); return; }
      if (['GET', 'HEAD'].includes(req.method) && parts[0] === 'exports' && parts.length >= 4) {
        const id = safeId(parts[1]); const version = safeId(parts[2]);
        if (!version.startsWith('export-')) throw new HttpError(400, 'Invalid export.');
        const relative = parts.slice(3); if (relative.some(p => !/^[a-zA-Z0-9_.-]+$/.test(p))) throw new HttpError(400, 'Invalid export file.');
        await serveFile(req, res, path.join(projectDir(id), 'out', version, ...relative), true); return;
      }
      if (['GET', 'HEAD'].includes(req.method) && (parts.length === 0 || (!['api', 'media', 'exports', 'reference'].includes(parts[0]) && parts.every(p => /^[a-zA-Z0-9_.-]+$/.test(p))))) {
        const relative = parts.length ? parts.join('/') : 'index.html';
        if (!['.html', '.js', '.css', '.svg', '.png', '.woff2'].includes(path.extname(relative))) throw new HttpError(404, 'Not found.');
        await serveFile(req, res, path.join(publicDir, relative)); return;
      }
      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      json(res, { error: error instanceof HttpError ? error.message : 'Local operation failed. Check that project files are valid and the folder is writable.' }, error instanceof HttpError ? error.status : 500);
    }
  });
  server.requestTimeout = 180000;
  server.on('close', () => mediaJobs.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const workspace = path.resolve(here, '../..'); const server = await createServer({ workspace });
  let port = Number(process.env.PORT) || 4317;
  for (;;) {
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); }); break; }
    catch (error) { if (error.code !== 'EADDRINUSE' || port >= 65535) throw error; port++; }
  }
  const url = `http://127.0.0.1:${port}`;
  await atomic(path.join(workspace, 'workflow', '.runtime.json'), JSON.stringify({ url, pid: process.pid, startedAt: new Date().toISOString() }, null, 2));
  console.log(`AI Video Workflow: ${url}`);
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
