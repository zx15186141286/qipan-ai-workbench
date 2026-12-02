import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { assemblyDraft } from '../public/assembly.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
const reply = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
async function fixture(t, handler = (req, res) => reply(res, {})) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'workflow-first-batch-'));
  const mock = http.createServer(handler), server = await createServer({ workspace });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`, endpoint = `http://127.0.0.1:${mock.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (url, method = 'GET', body) => {
    const response = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const p = (await request('/api/projects', 'POST', { title: 'First batch', duration: 5, shotCount: 1 })).body;
  const route = `/api/projects/${p.id}`;
  const upload = async (name, kind = 'image', shotId = p.shots[0].id) => {
    const response = await fetch(`${base}${route}/assets?${new URLSearchParams({ name, kind, shotId })}`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: kind === 'audio' ? Buffer.from('RIFF0000WAVEtest-audio') : png });
    assert.equal(response.status, 201); return response.json();
  };
  return { request, upload, route, p, endpoint };
}

test('assembly freezes media and captions, locks references and rejects stale or cross-project selections', async t => {
  const a = await fixture(t);
  let p = await a.upload('selected.png'); const visual = p.assets[0].id;
  p = await a.upload('voice.wav', 'audio'); const voice = p.assets.at(-1).id;
  p = (await a.request(`${a.route}/assets/${voice}`, 'PATCH', { revision: p.revision, audioRole: 'voice' })).body;
  p = await a.upload('bgm.wav', 'audio', ''); const bgm = p.assets.at(-1).id;
  p.shots[0].captions = [{ text: 'original captions', startMs: 200, endMs: 2000 }];
  p.assembly = assemblyDraft(p);
  let response = await a.request(a.route, 'PUT', p); assert.equal(response.status, 200); p = response.body;
  const saved = structuredClone(p.assembly), oldRevision = p.revision;
  p = await a.upload('new-unselected.png');
  await a.upload('new-unselected-bgm.wav', 'audio', '');
  p = (await a.request(a.route)).body;
  p.shots[0].captions = [{ text: 'new captions', startMs: 0, endMs: 3000 }];
  p = (await a.request(a.route, 'PUT', p)).body;
  assert.deepEqual(p.assembly, saved);
  const { body: { plan } } = await a.request(a.route + '/render/prepare', 'POST', {});
  assert.equal(plan.shots[0].visual.id, visual); assert.equal(plan.shots[0].voice.id, voice);
  assert.equal(plan.backgroundAudio.id, bgm); assert.equal(plan.shots[0].captions[0].text, 'original captions');
  for (const id of [visual, voice, bgm]) assert.equal((await a.request(`${a.route}/assets/${id}`, 'DELETE')).status, 409);
  assert.equal((await a.request(`${a.route}/assets/${voice}`, 'PATCH', { revision: p.revision, audioRole: 'sfx' })).status, 409);
  assert.equal((await a.request(a.route, 'PUT', { ...p, revision: oldRevision })).status, 409);
  const bad = structuredClone(p); bad.assembly.shots[0].visualId = 'another-project-image';
  assert.equal((await a.request(a.route, 'PUT', bad)).status, 400);
  response = await a.request(a.route + '/render', 'POST', { revision: oldRevision, requireAssembly: true });
  assert.equal(response.status, 409);
  p.shots.push({ ...p.shots[0], id: 'new-shot' });
  response = await a.request(a.route, 'PUT', p); assert.equal(response.status, 200);
  assert.equal(response.body.assembly, null);
  assert.equal((await a.request(a.route + '/render', 'POST', { requireAssembly: true })).status, 400);
});

test('uncertain paid submission is classified but never automatically resubmitted', async t => {
  let calls = 0;
  const a = await fixture(t, (req, res) => { calls++; reply(res, {}, 502); });
  await a.request('/api/config', 'PUT', { profiles: [{ id: 'image', capability: 'image', protocol: 'media-json', endpoint: a.endpoint, resultType: 'url', resultPath: 'url' }] });
  const payload = { capability: 'image', profileId: 'image', prompt: 'test', operationId: 'same-operation' };
  let r = await a.request(a.route + '/jobs', 'POST', payload);
  assert.equal(r.body.job.status, 'uncertain'); assert.equal(r.body.job.failure.category, 'upstream');
  assert.equal(r.body.job.recovery.action, 'verify');
  await a.request(a.route + '/jobs', 'POST', payload); await a.request(a.route + '/jobs');
  assert.equal(calls, 1);
});

test('queries and downloads recover with bounded retries while preserving the original paid job', async t => {
  let submits = 0, queries = 0, downloads = 0, queryStatus = 503, downloadStatus = 503;
  const a = await fixture(t, (req, res) => {
    if (req.url === '/generate') { submits++; return reply(res, { id: 'original-provider-id', status: 'pending' }); }
    if (req.url.startsWith('/query/')) {
      queries++;
      return queryStatus ? reply(res, {}, queryStatus) : reply(res, { status: 'done', url: a.endpoint + '/image.png' });
    }
    downloads++;
    if (downloadStatus) return reply(res, {}, downloadStatus);
    res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png);
  });
  await a.request('/api/config', 'PUT', { profiles: [{ id: 'async', capability: 'image', protocol: 'media-json', endpoint: a.endpoint + '/generate', async: true, jobIdPath: 'id', statusPath: 'status', successValues: ['done'], failureValues: ['failed'], pollEndpoint: a.endpoint + '/query/{{jobId}}', pollMethod: 'GET', resultType: 'url', resultPath: 'url' }] });
  const started = (await a.request(a.route + '/jobs', 'POST', { capability: 'image', profileId: 'async', prompt: 'test', operationId: 'recover-original' })).body.job;
  const jobRoute = `${a.route}/jobs/${started.id}`;
  let r = await a.request(jobRoute + '/poll', 'POST', {});
  assert.equal(queries, 3); assert.equal(submits, 1);
  assert.equal(r.body.job.failure.stage, 'query'); assert.equal(r.body.job.recovery.action, 'query');
  queryStatus = 401;
  r = await a.request(jobRoute + '/poll', 'POST', {});
  assert.equal(queries, 4); assert.equal(r.body.job.failure.category, 'authentication');
  queryStatus = 0;
  r = await a.request(jobRoute + '/poll', 'POST', {});
  assert.equal(r.body.job.status, 'ready'); assert.equal(r.body.job.failure, null);
  await a.request(jobRoute + '/import', 'POST', {});
  assert.equal(downloads, 3);
  let job = (await a.request(a.route + '/jobs')).body.jobs[0];
  assert.equal(job.failure.stage, 'import'); assert.equal(job.recovery.action, 'import');
  assert.equal(job.recovery.canQuery, true);
  await a.request(jobRoute + '/poll', 'POST', {});
  assert.equal(queries, 6);
  downloadStatus = 0;
  r = await a.request(jobRoute + '/import', 'POST', {});
  assert.equal(r.status, 200); assert.equal(r.body.job.status, 'imported');
  assert.equal(r.body.job.failure, null); assert.equal(submits, 1);
  await a.request(jobRoute + '/import', 'POST', {});
  assert.equal(downloads, 4); assert.equal((await a.request(a.route)).body.assets.length, 1);
});
