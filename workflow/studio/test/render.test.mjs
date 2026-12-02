import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRenderManager } from '../lib/render.mjs';
import { compositionSource } from '../render/source.mjs';

async function fixture(t, id = 'render-test') {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'workflow-render-test-'));
  const directory = path.join(workspace, 'projects', id);
  await mkdir(path.join(directory, 'assets'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const project = { id, revision: 4, title: 'Draft render', brief: { aspectRatio: '9:16', duration: 2 }, shots: [{ id: 'shot-1', scene: 'First', duration: 1, subtitle: 'Caption one', status: 'approved' }, { id: 'shot-2', scene: 'Second', duration: 1, narration: 'Caption two', status: 'approved' }], assets: [], reviews: { assets: true } };
  async function asset(id, kind, shotId) {
    const ext = { image: 'png', video: 'mp4', audio: 'wav' }[kind];
    const item = { id, kind, shotId, path: `assets/${id}.${ext}`, name: id };
    await writeFile(path.join(directory, item.path), Buffer.from(id));
    project.assets.push(item);
    return item;
  }
  await asset('first-image', 'image', 'shot-1');
  await asset('second-image', 'image', 'shot-2');
  return { workspace, project, asset, directory };
}

async function settled(manager, id) {
  for (let index = 0; index < 500; index++) {
    const job = await manager.get(id);
    if (job && ['done', 'failed'].includes(job.status)) return job;
    await delay(10);
  }
  throw new Error('Render did not finish.');
}

test('plan chooses latest video before image and latest audio in each scope', async t => {
  const app = await fixture(t);
  await app.asset('old-video', 'video', 'shot-1');
  await app.asset('new-video', 'video', 'shot-1');
  await app.asset('newer-image', 'image', 'shot-1');
  await app.asset('old-music', 'audio', '');
  await app.asset('music', 'audio', '');
  await app.asset('effect', 'audio', 'shot-2');
  const manager = createRenderManager({ workspace: app.workspace });
  const plan = await manager.prepare(app.project, { bgmVolume: 0, subtitles: false });
  assert.equal(plan.shots[0].visual.id, 'new-video');
  assert.equal(plan.shots[1].visual.id, 'second-image');
  assert.equal(plan.backgroundAudio.id, 'music');
  assert.equal(plan.shots[1].audio.id, 'effect');
  assert.deepEqual(plan.shots.map(shot => [shot.from, shot.durationInFrames]), [[0, 30], [30, 30]]);
  assert.equal(plan.options.bgmVolume, 0);
  assert.equal(plan.options.subtitles, false);
  assert.equal(plan.width, 720);
  assert.equal(plan.height, 1280);
  assert.equal(plan.shots[1].captions[0].timestampMs, null);
  assert.equal(plan.shots[1].captions[0].text, 'Caption two');
});

test('plan rejects missing visuals, escapes, invalid options and oversized timelines', async t => {
  const app = await fixture(t);
  const manager = createRenderManager({ workspace: app.workspace });
  await assert.rejects(manager.prepare({ ...app.project, assets: [] }), /shot-1.*image or video/);
  await assert.rejects(manager.prepare(app.project, { bgmVolume: 2 }), /between 0 and 1/);
  await assert.rejects(manager.prepare(app.project, { subtitles: 'false' }), /enabled or disabled/);
  const bad = structuredClone(app.project);
  bad.assets[0].path = '../outside.png';
  await assert.rejects(manager.prepare(bad), /imported project media/);
  bad.assets[0].path = 'assets/missing.png';
  await assert.rejects(manager.prepare(bad), /missing/);
  await assert.rejects(manager.prepare({ ...app.project, shots: app.project.shots.map(shot => ({ ...shot, duration: 400 })) }), /10 minutes/);
  const rounded = await manager.prepare({ ...app.project, shots: app.project.shots.map(shot => ({ ...shot, duration: 0.01 })) });
  assert.equal(rounded.durationInFrames, 2);
  assert.ok(rounded.warnings.some(warning => warning.includes('rounded')));
});

test('asset junctions cannot escape the project', async t => {
  const app = await fixture(t);
  const external = path.join(app.workspace, 'external');
  await mkdir(external);
  await writeFile(path.join(external, 'first-image.png'), 'outside');
  await rm(path.join(app.directory, 'assets'), { recursive: true });
  await symlink(external, path.join(app.directory, 'assets'), process.platform === 'win32' ? 'junction' : 'dir');
  const manager = createRenderManager({ workspace: app.workspace });
  await assert.rejects(manager.prepare(app.project), /paths must stay/);
});

test('render snapshots survive asset deletion and retain editable source without raw failures', async t => {
  const app = await fixture(t);
  let begin;
  const started = new Promise(resolve => { begin = resolve; });
  let resume;
  const paused = new Promise(resolve => { resume = resolve; });
  const manager = createRenderManager({ workspace: app.workspace, renderImplementation: async ({ folder, update }) => {
    begin(); await paused;
    assert.equal(await readFile(path.join(folder, 'source/public/assets/first-image.png'), 'utf8'), 'first-image');
    await writeFile(path.join(folder, 'video.mp4'), 'rendered');
    await update({ progress: 0.7 });
  } });
  const initial = await manager.start(app.project);
  assert.equal(initial.status, 'queued');
  await started;
  await assert.rejects(manager.start(app.project), error => error.status === 409);
  await unlink(path.join(app.directory, app.project.assets[0].path));
  resume();
  const final = await settled(manager, app.project.id);
  assert.equal(final.status, 'done');
  assert.equal(final.progress, 1);
  assert.match(final.videoUrl, /\/renders\/render-test\/render-.*\/video.mp4$/);
  const source = await readFile(path.join(app.directory, 'out', initial.id, 'source/index.jsx'), 'utf8');
  assert.match(source, /Sequence name="First" from=\{0\}/);
  assert.match(source, /CanvasImage/);
  const zip = await readFile(path.join(app.directory, 'out', initial.id, 'remotion-source.zip'));
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.ok(zip.includes(Buffer.from('first-image')));
  assert.deepEqual(await createRenderManager({ workspace: app.workspace }).get(app.project.id), final);
});

test('a global queue runs one renderer and failures are sanitized', async t => {
  const first = await fixture(t, 'one');
  const second = await fixture(t, 'two');
  let active = 0; let maximum = 0;
  const runner = async () => { active++; maximum = Math.max(maximum, active); await delay(25); active--; throw new Error('private C:/path credential-secret'); };
  const a = createRenderManager({ workspace: first.workspace, renderImplementation: runner });
  const b = createRenderManager({ workspace: second.workspace, renderImplementation: runner });
  await Promise.all([a.start(first.project), b.start(second.project)]);
  const results = await Promise.all([settled(a, 'one'), settled(b, 'two')]);
  assert.equal(maximum, 1);
  for (const job of results) { assert.equal(job.status, 'failed'); assert.ok(!JSON.stringify(job).includes('credential-secret')); }
});

test('restart marks interrupted work failed instead of showing an endless render', async t => {
  const app = await fixture(t);
  const out = path.join(app.directory, 'out');
  await mkdir(path.join(out, 'render-interrupted'), { recursive: true });
  await writeFile(path.join(out, 'render-state.json'), JSON.stringify({ id: 'render-interrupted', projectId: app.project.id, status: 'rendering', progress: 0.4 }));
  const manager = createRenderManager({ workspace: app.workspace });
  const job = await manager.get(app.project.id);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /stopped/);
});

test('generated source freezes short video and safely serializes quoted caption text', () => {
  const source = compositionSource({ width: 720, height: 1280, fps: 30, durationInFrames: 60, options: { subtitles: true, sfxVolume: 0.8, fit: 'contain' }, shots: [{ id: 'shot-1', scene: 'Quoted "shot"', from: 0, durationInFrames: 60, visual: { kind: 'video', src: 'assets/video.mp4', sourceFrames: 20 }, captions: [{ text: '</script> "hello"', startMs: 0, endMs: 2000, timestampMs: null, confidence: null }] }] });
  assert.match(source, /Freeze frame=\{19\}/);
  assert.match(source, /from=\{20\} durationInFrames=\{40\}/);
  assert.ok(source.includes('muted'));
  assert.ok(source.includes('Quoted \\"shot\\"'));
});
