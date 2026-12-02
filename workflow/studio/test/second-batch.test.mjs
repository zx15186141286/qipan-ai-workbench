import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../server.mjs';
import { mergeProject } from '../public/project-merge.js';
import { transcriptCaptions } from '../lib/speech.mjs';
import { assemblyDraft } from '../public/assembly.js';

async function fixture(t, options = {}) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'captions-chain-'));
  const counts = { voice: 0, stt: 0 };
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.url === '/voice') { counts.voice++; res.setHeader('Content-Type', 'audio/wav'); res.end(Buffer.from('RIFF0000WAVEtest-audio')); }
    else {
      counts.stt++;
      assert.match(JSON.parse(body).audio, /^data:audio\/wav;base64,/);
      if (options.beforeTranscript) await options.beforeTranscript();
      res.writeHead(options.fail ? 502 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ words: [{ text: '语音字幕', start: .2, end: options.end || 1.5 }] }));
    }
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  let server, base, token;
  async function start() {
    server = await createServer({ workspace }); await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    ({ token } = await (await fetch(base + '/api/bootstrap')).json());
  }
  await start();
  async function stop() { server.closeAllConnections(); await new Promise(r => server.close(r)); }
  t.after(async () => { await stop(); mock.closeAllConnections(); await new Promise(r => mock.close(r)); await rm(workspace, { recursive: true, force: true }); });
  const request = async (url, method = 'GET', body) => {
    const res = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const endpoint = `http://127.0.0.1:${mock.address().port}`;
  const profiles = [
    { id: 'voice', name: '模拟配音', capability: 'voice', protocol: 'media-binary', endpoint: endpoint + '/voice', model: 'voice-model', requestTemplate: { prompt: '{{prompt}}' } },
    { id: 'stt', name: '模拟转写', capability: 'transcription', protocol: 'transcription-json', endpoint: endpoint + '/stt', model: 'stt-model', requestTemplate: { audio: '{{audio}}' }, resultPath: 'words' },
  ];
  assert.equal((await request('/api/config', 'PUT', { profiles })).status, 200);
  const p = (await request('/api/projects', 'POST', { duration: 5, shotCount: 1 })).body;
  const route = `/api/projects/${p.id}`;
  const submit = async (extra = {}) => request(route + '/jobs', 'POST', { capability: 'voice', operationId: 'one-voice', shotId: 'shot-01', prompt: '语音字幕', autoTranscribe: true, transcriptionProfileId: 'stt', ...extra });
  const until = async predicate => {
    for (let i = 0; i < 100; i++) { const jobs = (await request(route + '/jobs')).body.jobs; if (predicate(jobs)) return jobs; await delay(100); }
    throw new Error('Caption chain did not settle');
  };
  const upload = async () => {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
    const res = await fetch(`${base}${route}/assets?kind=image&shotId=shot-01&name=frame`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: bytes });
    assert.equal(res.status, 201); return res.json();
  };
  return { request, route, profiles, p, submit, until, counts, upload, restart: async () => { await stop(); await start(); } };
}

test('opted-in voice auto imports, transcribes once and freezes existing assembly captions', async t => {
  const a = await fixture(t);
  const p = await a.upload(); p.shots[0].captions = [{ text: '旧字幕', startMs: 0, endMs: 1000 }]; p.assembly = assemblyDraft(p);
  assert.equal((await a.request(a.route, 'PUT', p)).status, 200);
  const { body: { job } } = await a.submit();
  await a.until(jobs => jobs.find(j => j.id === job.id)?.captionChain?.status === 'done');
  let project = (await a.request(a.route)).body;
  assert.equal(project.assets.filter(a => a.kind === 'audio').length, 1);
  assert.equal(project.shots[0].captions[0].startMs, 200);
  assert.equal(project.shots[0].captionsAudioAssetId, project.assets.at(-1).id);
  assert.equal(project.assembly.shots[0].captions[0].text, '旧字幕');
  await a.submit(); await a.request(`${a.route}/jobs/${job.id}/captions`, 'POST', {});
  await a.restart(); await a.request(`${a.route}/jobs/${job.id}/captions`, 'POST', {});
  assert.deepEqual(a.counts, { voice: 1, stt: 1 });
  project.shots[0].scene = '继续编辑';
  project = (await a.request(a.route, 'PUT', project)).body;
  assert.ok(project.shots[0].captionsAudioAssetId);
});

test('missing or invalid transcription profile rejects before generating voice; opt-out remains independent', async t => {
  const a = await fixture(t);
  assert.equal((await a.submit({ transcriptionProfileId: 'missing' })).status, 400);
  a.profiles[1].requestTemplate = { prompt: '{{prompt}}' };
  await a.request('/api/config', 'PUT', { profiles: a.profiles });
  assert.equal((await a.submit()).status, 400);
  assert.deepEqual(a.counts, { voice: 0, stt: 0 });
  const r = await a.submit({ autoTranscribe: false }); assert.equal(r.body.job.status, 'ready');
  assert.equal(r.body.job.captionChain, undefined); assert.deepEqual(a.counts, { voice: 1, stt: 0 });
});

test('uncertain STT survives restart and recovery never submits paid requests again', async t => {
  const a = await fixture(t, { fail: true });
  const { body: { job } } = await a.submit();
  await a.until(jobs => jobs.find(j => j.id === job.id)?.captionChain?.status === 'attention');
  await a.restart();
  for (let i = 0; i < 3; i++) await a.request(`${a.route}/jobs/${job.id}/captions`, 'POST', {});
  const jobs = (await a.request(a.route + '/jobs')).body.jobs;
  assert.equal(jobs.find(j => j.parentJobId)?.status, 'uncertain');
  assert.deepEqual(a.counts, { voice: 1, stt: 1 });
  assert.equal((await a.request(a.route)).body.assets.length, 1);
});

test('overlong captions remain recoverable without regenerating voice or STT', async t => {
  const a = await fixture(t, { end: 6.25 });
  const { body: { job } } = await a.submit();
  const jobs = await a.until(jobs => jobs.find(j => j.id === job.id)?.captionChain?.status === 'attention');
  assert.match(jobs.find(j => j.id === job.id).captionChain.error, /6.25/);
  const p = (await a.request(a.route)).body; assert.ok(!p.shots[0].captions?.length);
  p.shots[0].duration = 7; await a.request(a.route, 'PUT', p);
  await a.request(`${a.route}/jobs/${job.id}/captions`, 'POST', {});
  assert.equal((await a.request(a.route)).body.shots[0].captions[0].endMs, 6250);
  assert.deepEqual(a.counts, { voice: 1, stt: 1 });
});

test('manual caption edits during STT are preserved until explicit adoption', async t => {
  let app;
  const a = app = await fixture(t, { beforeTranscript: async () => {
    const p = (await app.request(app.route)).body;
    p.shots[0].captions = [{ text: '人工修改', startMs: 0, endMs: 1000 }];
    assert.equal((await app.request(app.route, 'PUT', p)).status, 200);
  } });
  const { body: { job } } = await a.submit();
  const jobs = await a.until(jobs => jobs.find(j => j.id === job.id)?.captionChain?.status === 'attention');
  assert.equal((await a.request(a.route)).body.shots[0].captions[0].text, '人工修改');
  const child = jobs.find(j => j.parentJobId);
  assert.equal(child.status, 'ready');
  const adopted = await a.request(`${a.route}/jobs/${child.id}/import`, 'POST', {});
  assert.equal(adopted.body.project.shots[0].captions[0].text, '语音字幕');
  await a.request(`${a.route}/jobs/${job.id}/captions`, 'POST', {});
  assert.deepEqual(a.counts, { voice: 1, stt: 1 });
});

test('background merge retains user edits and rejects overlapping captions; invalid STT has no empty success', () => {
  const base = { id: 'p', revision: 1, shots: [{ id: 's', scene: 'old', captions: [] }], assets: [], reviews: { assets: true } };
  const local = structuredClone(base); local.shots[0].scene = '用户新场景';
  const remote = structuredClone(base); remote.revision = 3; remote.shots[0].captions = [{ text: '真实字幕' }]; remote.assets = [{ id: 'voice' }]; remote.reviews.assets = false;
  const merged = mergeProject(base, local, remote);
  assert.equal(merged.shots[0].scene, '用户新场景'); assert.equal(merged.shots[0].captions[0].text, '真实字幕'); assert.equal(merged.revision, 3);
  local.shots[0].captions = [{ text: '人工字幕' }]; assert.throws(() => mergeProject(base, local, remote), /冲突/);
  assert.throws(() => transcriptCaptions([{ type: 'audio_event', text: 'noise', start: 0, end: 1 }]), /有效/);
});

test('voice reserves the full caption chain before payment and transfers child reservation without double counting', async t => {
  const a = await fixture(t);
  a.profiles[0].pricing = { unit: 'task', currency: 'CNY', unitPrice: 1 };
  a.profiles[1].pricing = { unit: 'task', currency: 'CNY', unitPrice: 2 };
  await a.request('/api/config', 'PUT', { profiles: a.profiles });
  let p = (await a.request(a.route)).body; p.workflow.budget = 2;
  p = (await a.request(a.route, 'PUT', p)).body;
  assert.equal((await a.submit()).status, 409);
  assert.deepEqual(a.counts, { voice: 0, stt: 0 });
  p.workflow.budget = 3; await a.request(a.route, 'PUT', p);
  const { body: { job } } = await a.submit();
  assert.equal((await a.request(a.route + '/costs')).body.committed, 3);
  await a.until(jobs => jobs.find(j => j.id === job.id)?.captionChain?.status === 'done');
  const report = (await a.request(a.route + '/costs')).body;
  assert.equal(report.committed, 3); assert.equal(report.estimated, 3); assert.equal(report.entries.length, 2);
  assert.deepEqual(a.counts, { voice: 1, stt: 1 });
});
