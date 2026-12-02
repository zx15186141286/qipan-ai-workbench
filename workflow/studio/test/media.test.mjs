import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from '../server.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
async function fixture(t, handler) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'workflow-media-test-'));
  const mock = http.createServer(handler);
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const server = await createServer({ workspace });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => mock.close(resolve))]); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const bootstrap = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, { method, headers: { 'X-Workflow-Token': bootstrap.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const project = (await request('/api/projects', 'POST', { title: 'Media test', brief: { duration: 5, shotCount: 1 } })).body;
  return { workspace, request, project, base, token: bootstrap.token, route: `/api/projects/${project.id}`, endpoint: `http://127.0.0.1:${mock.address().port}` };
}
const profile = (endpoint, extra = {}) => ({ id: 'image-provider', name: 'Image provider', capability: 'image', protocol: 'media-json', endpoint, resultType: 'base64', resultPath: 'result', requestTemplate: { prompt: '{{prompt}}', duration: '{{duration}}' }, ...extra });
const respond = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

test('GPT images route reference bytes to multipart edits and preserve text generation, model overrides and adoption', async t => {
  const calls = [];
  const app = await fixture(t, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const response = new Response(Buffer.concat(chunks), { headers: { 'Content-Type': req.headers['content-type'] } });
    const multipart = req.headers['content-type'].startsWith('multipart/form-data; boundary=');
    const data = multipart ? await response.formData() : await response.json();
    for (const [key, value] of Object.entries({ size: '3840x2160', quality: 'high', output_format: 'png' })) assert.equal(multipart ? data.get(key) : data[key], value);
    const file = multipart ? data.get('image[]') : null;
    calls.push({ url: req.url, auth: req.headers.authorization, model: multipart ? data.get('model') : data.model, prompt: multipart ? data.get('prompt') : data.prompt, bytes: file ? Buffer.from(await file.arrayBuffer()) : null, type: file?.type });
    respond(res, { data: [{ b64_json: png.toString('base64') }] });
  });
  const config = { id: 'gpt', capability: 'image', protocol: 'openai-images', endpoint: app.endpoint + '/v1/images/generations', model: 'gpt-image-2', imageSize: '3840x2160', imageQuality: 'high', models: ['gpt-image-2', 'gpt-image-2.5-flare'], apiKey: 'test-gpt-key' };
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [config] })).status, 200);
  const saved = (await app.request('/api/bootstrap')).body.config.profiles[0];
  assert.equal(saved.imageSize, config.imageSize);
  assert.equal(saved.imageQuality, config.imageQuality);
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [{ ...config, imageSize: '9999x9999' }] })).status, 400);
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [{ ...config, imageQuality: 'invalid' }] })).status, 400);
  const uploaded = await fetch(app.base + app.route + '/assets?kind=image&name=reference.png', { method: 'POST', headers: { 'X-Workflow-Token': app.token }, body: png });
  assert.equal(uploaded.status, 201);
  const referenceAssetId = (await uploaded.json()).assets.at(-1).id;
  const input = { capability: 'image', profileId: 'gpt', referenceAssetId, inputMode: 'image', prompt: 'Change the background', model: 'gpt-image-2.5-flare', operationId: 'gpt-edit' };
  const edit = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
  assert.equal(edit.status, 'ready');
  assert.deepEqual(calls[0], { url: '/v1/images/edits', auth: 'Bearer test-gpt-key', model: input.model, prompt: input.prompt, bytes: png, type: 'image/png' });
  await app.request(app.route + '/jobs', 'POST', input);
  assert.equal(calls.length, 1);
  const adopted = (await app.request(`${app.route}/jobs/${edit.id}/import`, 'POST', {})).body;
  const asset = adopted.project.assets.find(a => a.id === adopted.job.assetId);
  assert.deepEqual(await readFile(path.join(app.workspace, 'projects', app.project.id, asset.path)), png);
  const textOnly = (await app.request(app.route + '/jobs', 'POST', { ...input, operationId: 'gpt-text', referenceAssetId: '', inputMode: 'prompt' })).body.job;
  assert.equal(textOnly.status, 'ready');
  assert.equal(calls[1].url, '/v1/images/generations'); assert.equal(calls[1].bytes, null);
  assert.equal((await app.request(app.route + '/jobs', 'POST', { ...input, referenceAssetId: '', operationId: 'missing-reference' })).status, 400);
  assert.equal((await app.request(app.route + '/jobs', 'POST', { ...input, model: 'text-model', operationId: 'invalid-model' })).status, 400);
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [{ ...config, capability: 'video' }] })).status, 400);
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [{ ...config, endpoint: app.endpoint + '/wrong' }] })).status, 400);
  assert.equal(calls.length, 2);
  const disk = await readFile(path.join(app.workspace, 'projects', app.project.id, 'generation-jobs.json'), 'utf8');
  assert.ok(!disk.includes('test-gpt-key'));
});

test('GPT image URL responses can be adopted while malformed responses and gateway failures remain uncertain', async t => {
  let calls = 0;
  const app = await fixture(t, async (req, res) => {
    if (req.url === '/image.png') {
      assert.equal(req.headers.authorization, undefined);
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); return;
    }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks)); calls++;
    if (input.prompt === 'gateway') return respond(res, { error: 'private upstream details' }, 502);
    respond(res, input.prompt === 'link' ? { data: [{ url: app.endpoint + '/image.png' }] } : input.prompt === 'unsafe' ? { data: [{ url: 'file:///private.png' }] } : { error: 'private upstream details' });
  });
  await app.request('/api/config', 'PUT', { profiles: [{ id: 'gpt', capability: 'image', protocol: 'openai-images', endpoint: app.endpoint + '/v1/images/generations', model: 'gpt-image-2', apiKey: 'test-key' }] });
  for (const prompt of ['link', 'missing', 'gateway', 'unsafe']) {
    const input = { capability: 'image', prompt, operationId: prompt };
    const job = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
    assert.equal(job.status, prompt === 'link' ? 'ready' : 'uncertain');
    assert.ok(!job.error.includes('private upstream details'));
    if (prompt === 'link') {
      const adopted = (await app.request(`${app.route}/jobs/${job.id}/import`, 'POST', {})).body;
      const asset = adopted.project.assets.find(a => a.id === adopted.job.assetId);
      assert.deepEqual(await readFile(path.join(app.workspace, 'projects', app.project.id, asset.path)), png);
    }
    if (prompt === 'missing') assert.match(job.error, /b64_json.*url/);
    if (prompt === 'gateway') assert.match(job.error, /HTTP 502/);
    await app.request(app.route + '/jobs', 'POST', input);
  }
  assert.equal(calls, 4);
});

test('media operations deduplicate, preserve independent profiles and restore adopted assets from cache', async t => {
  let calls = 0;
  const app = await fixture(t, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks)); assert.equal(input.duration, 5); calls++;
    respond(res, { result: png.toString('base64') });
  });
  const config = await app.request('/api/config', 'PUT', { profiles: [profile(app.endpoint), profile(app.endpoint, { id: 'video-provider', capability: 'video' }), profile(app.endpoint, { id: 'image-second' })], activeProfiles: { image: 'image-second', video: 'video-provider' } });
  assert.equal(config.status, 200); assert.equal(config.body.activeProfiles.image, 'image-second'); assert.equal(config.body.activeProfiles.video, 'video-provider');
  const body = { operationId: 'operation-one', capability: 'image', shotId: app.project.shots[0].id, prompt: 'Quoted "中文"' };
  const submissions = await Promise.all([app.request(app.route + '/jobs', 'POST', body), app.request(app.route + '/jobs', 'POST', body)]);
  assert.equal(calls, 1); assert.equal(submissions[0].body.job.id, submissions[1].body.job.id);
  const jobs = (await app.request(app.route + '/jobs')).body.jobs;
  assert.equal(jobs[0].status, 'ready'); assert.equal('snapshot' in jobs[0], false); assert.equal('result' in jobs[0], false);
  const id = jobs[0].id;
  let adopted = (await app.request(`${app.route}/jobs/${id}/import`, 'POST', {})).body;
  assert.equal(adopted.project.assets.length, 1);
  await app.request(`${app.route}/assets/${adopted.job.assetId}`, 'DELETE');
  adopted = (await app.request(`${app.route}/jobs/${id}/import`, 'POST', {})).body;
  assert.equal(adopted.project.assets.length, 1); assert.equal(calls, 1);
  const plan = await app.request(app.route + '/render/prepare', 'POST', { subtitles: true });
  assert.equal(plan.status, 200); assert.equal(plan.body.plan.shots[0].visual.id, adopted.job.assetId);
  assert.deepEqual((await app.request(app.route + '/render')).body, { job: null });
});

test('existing async tasks never receive credentials belonging to a replacement provider', async t => {
  const received = [];
  const app = await fixture(t, async (req, res) => {
    for await (const chunk of req) { /* Consume request body. */ }
    received.push([req.url, req.headers.authorization]);
    respond(res, req.url === '/submit' ? { id: 'provider-task', status: 'pending' } : { status: 'completed', result: png.toString('base64') });
  });
  const original = profile(app.endpoint + '/submit', { async: true, pollEndpoint: app.endpoint + '/poll/{{jobId}}', apiKey: 'original-test-key' });
  await app.request('/api/config', 'PUT', { profiles: [original] });
  const job = (await app.request(app.route + '/jobs', 'POST', { operationId: 'async-one', capability: 'image', prompt: 'test' })).body.job;
  assert.equal(job.status, 'pending'); assert.equal(job.providerJobId, 'provider-task');
  await app.request('/api/config', 'PUT', { profiles: [{ ...original, endpoint: app.endpoint + '/replacement', apiKey: 'replacement-test-key' }] });
  let result = (await app.request(`${app.route}/jobs/${job.id}/poll`, 'POST', {})).body.job;
  assert.equal(result.status, 'pending'); assert.match(result.error, /older API configuration/); assert.equal(received.length, 1);
  await app.request('/api/config', 'PUT', { profiles: [original] });
  result = (await app.request(`${app.route}/jobs/${job.id}/poll`, 'POST', {})).body.job;
  assert.equal(result.status, 'ready'); assert.deepEqual(received, [['/submit', 'Bearer original-test-key'], ['/poll/provider-task', 'Bearer original-test-key']]);
  const persisted = await readFile(path.join(app.workspace, 'projects', app.project.id, 'generation-jobs.json'), 'utf8');
  assert.ok(!persisted.includes('original-test-key')); assert.ok(!persisted.includes('replacement-test-key'));
});

test('authenticated downloads reject changed credentials and reuse cached files on re-adoption', async t => {
  let downloads = 0;
  const app = await fixture(t, async (req, res) => {
    for await (const chunk of req) { /* Consume request body. */ }
    if (req.url === '/file') { downloads++; assert.equal(req.headers.authorization, 'Bearer original-key'); res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png); }
    else respond(res, { result: app.endpoint + '/file' });
  });
  const original = profile(app.endpoint + '/submit', { resultType: 'url', downloadAuth: true, apiKey: 'original-key' });
  await app.request('/api/config', 'PUT', { profiles: [original] });
  const job = (await app.request(app.route + '/jobs', 'POST', { operationId: 'url-one', capability: 'image', prompt: 'test' })).body.job;
  await app.request('/api/config', 'PUT', { profiles: [{ ...original, endpoint: app.endpoint + '/new', apiKey: 'new-key' }] });
  assert.equal((await app.request(`${app.route}/jobs/${job.id}/import`, 'POST', {})).status, 400); assert.equal(downloads, 0);
  await app.request('/api/config', 'PUT', { profiles: [original] });
  const adopted = (await app.request(`${app.route}/jobs/${job.id}/import`, 'POST', {})).body;
  await app.request(`${app.route}/assets/${adopted.job.assetId}`, 'DELETE');
  await app.request('/api/config', 'PUT', { profiles: [] });
  assert.equal((await app.request(`${app.route}/jobs/${job.id}/import`, 'POST', {})).status, 200); assert.equal(downloads, 1);
});

test('uncertain submissions are persisted and not retried by listing or repeated operations', async t => {
  let calls = 0;
  const app = await fixture(t, async (req, res) => { for await (const chunk of req) { /* Consume request body. */ } calls++; respond(res, { internal: 'private upstream error' }, 500); });
  await app.request('/api/config', 'PUT', { profiles: [profile(app.endpoint)] });
  const body = { operationId: 'uncertain-one', capability: 'image', prompt: 'test' };
  const result = (await app.request(app.route + '/jobs', 'POST', body)).body.job;
  assert.equal(result.status, 'uncertain'); assert.ok(!result.error.includes('private upstream error'));
  await app.request(app.route + '/jobs'); await app.request(app.route + '/jobs', 'POST', body);
  assert.equal(calls, 1);
});
