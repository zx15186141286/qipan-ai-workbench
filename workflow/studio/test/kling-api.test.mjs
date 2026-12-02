import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createServer } from '../server.mjs';
import { klingRequest, pollKling } from '../lib/kling-api.mjs';
import { profilesFor } from '../lib/media-profiles.mjs';
import { klingModels } from '../public/kling-models.js';

const input = { prompt: 'A quiet garden', duration: 5, aspectRatio: '9:16' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');

test('Kling models select documented routes and reject unsupported input before billing', () => {
  for (const model of klingModels) {
    const profile = profilesFor([{ id: 'kling', capability: 'video', protocol: 'kling-api', model: model.id }])[0];
    const text = klingRequest(profile, input);
    assert.equal(new URL(text.url).pathname, `/${model.textRoute}/${model.id}`);
    assert.equal(text.body.settings.aspect_ratio, '9:16');
    const image = klingRequest(profile, { ...input, image: `data:image/png;base64,${png.toString('base64')}` });
    assert.equal(new URL(image.url).pathname, `/image-to-video/${model.id}`);
    assert.equal(image.body.contents[1].url, png.toString('base64'));
    assert.equal(image.body.settings.aspect_ratio, undefined);
    assert.throws(() => klingRequest(profile, { ...input, duration: model.maxDuration + 1 }), /时长/);
    assert.throws(() => klingRequest(profile, { ...input, duration: 3.5 }), /时长/);
    assert.throws(() => klingRequest(profile, { ...input, image: 'data:image/webp;base64,AAAA' }), /PNG/);
    assert.throws(() => klingRequest(profile, { ...input, video: 'data:video/mp4;base64,AAAA' }), /首帧/);
  }
  assert.throws(() => profilesFor([{ protocol: 'kling-api', capability: 'image' }]));
  assert.throws(() => profilesFor([{ protocol: 'kling-api', capability: 'video', model: '../bad' }]));
});

test('Kling saves secrets separately and completes switch, submit, poll and import without resubmitting', async t => {
  const requests = [];
  let pollMode = 'succeeded';
  let endpoint;
  const mp4 = Buffer.from('0000ftypisomFAKE');
  const provider = http.createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
    if (req.url === '/video.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(mp4); return; }
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/tasks?')) {
      const id = new URL(req.url, endpoint).searchParams.get('task_ids');
      res.end(JSON.stringify({ code: 0, data: [{ id: pollMode === 'wrong-id' ? 'other' : id, status: pollMode === 'wrong-id' ? 'succeeded' : pollMode, outputs: [{ type: 'image', url: 'https://example.com/thumbnail.png' }, { type: 'video', url: endpoint + '/video.mp4' }] }] }));
    } else if (req.url === '/tasks') res.end(JSON.stringify({ code: 0, data: [] }));
    else res.end(JSON.stringify({ code: 0, data: { id: 'task-1', status: 'submitted' } }));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  endpoint = `http://127.0.0.1:${provider.address().port}`;
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'kling-workflow-'));
  const app = await createServer({ workspace }); app.listen(0, '127.0.0.1'); await once(app, 'listening');
  t.after(async () => { app.closeAllConnections(); provider.closeAllConnections(); await Promise.all([new Promise(r => app.close(r)), new Promise(r => provider.close(r))]); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  async function call(url, method = 'GET', body) {
    const response = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  }
  const profile = { id: 'kling', capability: 'video', protocol: 'kling-api', endpoint, model: 'kling-3.0', apiKey: 'test-kling-secret' };
  let result = await call('/api/config', 'PUT', { profiles: [profile] });
  assert.equal(result.status, 200);
  assert.equal(result.body.profiles[0].hasKey, true);
  assert.ok(!JSON.stringify(result.body).includes(profile.apiKey));
  assert.ok(!(await readFile(path.join(workspace, 'workflow/local-config.json'), 'utf8')).includes(profile.apiKey));
  assert.equal((await call('/api/config/profiles/kling/check', 'POST', {})).body.connected, true);
  assert.equal(requests[0].auth, 'Bearer test-kling-secret');
  const { body: project } = await call('/api/projects', 'POST', { title: 'Kling test', duration: 5, shotCount: 1 });
  const submit = { operationId: 'once', capability: 'video', shotId: 'shot-01', model: 'kling-4.0-flash', prompt: 'A garden' };
  const url = `/api/projects/${project.id}/jobs`;
  result = await call(url, 'POST', submit);
  assert.equal(result.status, 201); assert.equal(result.body.job.status, 'pending');
  const job = result.body.job;
  assert.equal(job.model, 'kling-4.0-flash');
  assert.equal(requests.at(-1).url, '/omni-video/kling-4.0-flash');
  assert.equal(requests.at(-1).body.settings.resolution, '720p');
  assert.equal(requests.at(-1).body.options.external_task_id, job.id);
  await call(url, 'POST', submit);
  assert.equal(requests.filter(r => r.url.startsWith('/omni-video/')).length, 1);
  pollMode = 'wrong-id';
  await assert.rejects(pollKling(profile, profile.apiKey, 'task-1'), /对应任务/);
  pollMode = 'processing';
  assert.equal((await call(`${url}/${job.id}/poll`, 'POST', {})).body.job.status, 'pending');
  pollMode = 'failed';
  assert.equal((await pollKling(profile, profile.apiKey, 'task-1')).status, 'failed');
  pollMode = 'succeeded';
  assert.equal((await call(`${url}/${job.id}/poll`, 'POST', {})).body.job.status, 'ready');
  result = await call(`${url}/${job.id}/import`, 'POST', {});
  assert.equal(result.status, 200); assert.equal(result.body.job.status, 'imported');
  assert.equal(result.body.project.assets[0].kind, 'video');
  assert.equal(requests.at(-1).auth, undefined);
  result = await call(url, 'POST', { ...submit, operationId: 'invalid', model: 'invalid-model' });
  assert.equal(result.status, 400);
  await call('/api/config', 'PUT', { profiles: [{ ...profile, apiKey: '', clearKey: true }] });
  const before = requests.length;
  assert.equal((await call(url, 'POST', { ...submit, operationId: 'missing-key' })).status, 400);
  assert.equal(requests.length, before);
});
