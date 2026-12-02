import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from '../server.mjs';
import { fillTemplate, responseValue } from '../lib/provider.mjs';

async function fixture(t) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'video-workflow-test-'));
  const server = await createServer({ workspace }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(workspace, { recursive: true, force: true }); });
  const bootstrap = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method = 'GET', body, extra = {}) => {
    const response = await fetch(base + route, { method, headers: { 'X-Workflow-Token': bootstrap.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  return { workspace, base, bootstrap, request };
}

const profile = endpoint => ({ id: 'manual', name: 'Manual API', endpoint, model: 'replaceable-model', protocol: 'chat-completions', authHeader: 'Authorization', authPrefix: 'Bearer ', requestTemplate: { model: '{{model}}', messages: [{ role: 'user', content: '{{prompt}}' }] }, responsePath: 'choices.0.message.content' });

test('templates substitute quotes and Chinese safely and reject prototype paths', () => {
  const prompt = 'A "quoted" line\n中文 {{model}}';
  const output = fillTemplate({ messages: [{ content: '{{prompt}}' }], model: '{{model}}' }, { prompt, model: 'example' });
  assert.equal(JSON.parse(JSON.stringify(output)).messages[0].content, prompt);
  assert.equal(responseValue({ choices: [{ message: { content: 'ok' } }] }, 'choices.0.message.content'), 'ok');
  assert.throws(() => responseValue({}, '__proto__.x'));
});

test('profiles persist only sanitized metadata; blank keys retain and clear removes', async t => {
  const app = await fixture(t); const secret = 'test-secret-that-is-never-returned';
  let result = await app.request('/api/config', 'PUT', { profiles: [{ ...profile('https://example.com/v1/chat/completions'), apiKey: secret }], activeProfileId: 'manual' });
  assert.equal(result.status, 200); assert.equal(result.body.profiles[0].hasKey, true); assert.ok(!JSON.stringify(result.body).includes(secret));
  const config = await readFile(path.join(app.workspace, 'workflow/local-config.json'), 'utf8'); assert.ok(!config.includes(secret));
  assert.ok((await readFile(path.join(app.workspace, 'workflow/.env.local'), 'utf8')).includes(secret));
  result = await app.request('/api/config', 'PUT', { profiles: [{ ...result.body.profiles[0], apiKey: '' }], activeProfileId: 'manual' }); assert.equal(result.body.profiles[0].hasKey, true);
  result = await app.request('/api/config', 'PUT', { profiles: [{ ...result.body.profiles[0], clearKey: true }], activeProfileId: 'manual' }); assert.equal(result.body.profiles[0].hasKey, false);
  assert.ok(!(await readFile(path.join(app.workspace, 'workflow/.env.local'), 'utf8')).includes(secret));
  result = await app.request('/api/config', 'PUT', { profiles: [profile('http://example.com/api')] }); assert.equal(result.status, 400);
  result = await app.request('/api/config', 'PUT', { profiles: [profile('https://example.com/api?api_key=bad')] }); assert.equal(result.status, 400);
});

test('projects persist edits, reject stale revisions, and allow optional review flags', async t => {
  const app = await fixture(t);
  let result = await app.request('/api/projects', 'POST', { title: 'Test project', idea: 'A short film', duration: 12, shotCount: 3 });
  assert.equal(result.status, 201); let project = result.body;
  assert.equal(project.shots.reduce((sum, s) => sum + s.duration, 0), 12);
  assert.ok(project.shots.every((s, i) => s.scene === `镜头${i + 1}` && s.visual === ''));
  result = await app.request(`/api/projects/${project.id}`, 'PUT', { ...project, script: 'A real script', reviews: { ...project.reviews, script: true } });
  assert.equal(result.status, 200); assert.equal(result.body.reviews.script, false); const stale = project; project = result.body;
  result = await app.request(`/api/projects/${project.id}`, 'PUT', stale); assert.equal(result.status, 409);
  result = await app.request(`/api/projects/${project.id}`, 'PUT', { ...project, reviews: { ...project.reviews, script: true } }); assert.equal(result.status, 200); project = result.body;
  result = await app.request(`/api/projects/${project.id}`, 'PUT', { ...project, reviews: { ...project.reviews, storyboard: true } }); assert.equal(result.status, 200); assert.equal(result.body.reviews.storyboard, true); project = result.body;
  result = await app.request(`/api/projects/${project.id}`, 'PUT', { ...project, shots: [{ ...project.shots[0], duration: 'not-a-number' }] }); assert.equal(result.status, 400);
  result = await app.request(`/api/projects/${project.id}`); assert.equal(result.body.revision, project.revision); assert.equal(result.body.script, 'A real script');
  const persisted = JSON.parse(await readFile(path.join(app.workspace, 'projects', project.id, 'workflow-project.json'), 'utf8')); assert.equal(persisted.script, 'A real script');
});

test('generation uses local mock API, preserves project, handles split UTF-8 and redacts errors', async t => {
  let received; let fail = false; const secret = 'mock-private-api-key';
  const mock = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk; received = { body: JSON.parse(raw), auth: req.headers.authorization };
    if (fail) { res.writeHead(401); res.end(secret); return; }
    const body = Buffer.from(JSON.stringify({ choices: [{ message: { content: '中文分镜 ' + secret } }] }));
    const split = body.indexOf(Buffer.from('中')) + 1;
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.write(body.subarray(0, split)); setTimeout(() => res.end(body.subarray(split)), 5);
  }); mock.listen(0, '127.0.0.1'); await once(mock, 'listening'); t.after(async () => { mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve)); });
  const app = await fixture(t); const endpoint = `http://127.0.0.1:${mock.address().port}/generate`;
  await app.request('/api/config', 'PUT', { profiles: [{ ...profile(endpoint), apiKey: secret }], activeProfileId: 'manual' });
  const { body: project } = await app.request('/api/projects', 'POST', { title: 'Mock', duration: 10, shotCount: 2 });
  let result = await app.request(`/api/projects/${project.id}/generate`, 'POST', { stage: 'script', prompt: '"quote"\n中文' });
  assert.equal(result.status, 200); assert.equal(result.body.text, '中文分镜 [REDACTED]'); assert.equal(received.body.messages[0].content, '"quote"\n中文'); assert.equal(received.auth, `Bearer ${secret}`); assert.equal(received.body.stream, false);
  result = await app.request(`/api/projects/${project.id}`); assert.equal(result.body.script, ''); assert.equal(result.body.revision, 1);
  fail = true; result = await app.request(`/api/projects/${project.id}/generate`, 'POST', { stage: 'script' }); assert.equal(result.status, 502); assert.ok(!JSON.stringify(result.body).includes(secret));
});

test('media imports validate content, ranges work, and export contains sources but no credentials', async t => {
  const app = await fixture(t); const secret = 'private-export-test-key';
  await app.request('/api/config', 'PUT', { profiles: [{ ...profile('https://example.com/chat'), apiKey: secret }], activeProfileId: 'manual' });
  const { body: project } = await app.request('/api/projects', 'POST', { title: 'Export project', duration: 10, shotCount: 2 });
  const assetRoute = `${app.base}/api/projects/${project.id}/assets?kind=image&shotId=${project.shots[0].id}&name=test.png`;
  let response = await fetch(assetRoute, { method: 'POST', headers: { 'X-Workflow-Token': app.bootstrap.token, 'Content-Type': 'image/png' }, body: Buffer.from('not an image') }); assert.equal(response.status, 415);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
  response = await fetch(assetRoute, { method: 'POST', headers: { 'X-Workflow-Token': app.bootstrap.token, 'Content-Type': 'image/png' }, body: image }); assert.equal(response.status, 201);
  const updated = await response.json(); assert.equal(updated.assets.length, 1);
  response = await fetch(app.base + updated.assets[0].url, { headers: { Range: 'bytes=0-7' } }); assert.equal(response.status, 206); assert.deepEqual(Buffer.from(await response.arrayBuffer()), image.subarray(0, 8));
  const result = await app.request(`/api/projects/${project.id}/export`, 'POST'); assert.equal(result.status, 200); assert.ok(result.body.files.some(f => f.name.endsWith('.zip')));
  response = await fetch(app.base + result.body.zipUrl); const zip = Buffer.from(await response.arrayBuffer()); assert.equal(zip.readUInt32LE(0), 0x04034b50); assert.ok(!zip.includes(Buffer.from(secret))); assert.ok(zip.includes(Buffer.from('DRAFT: shot timings only'))); assert.ok(zip.includes(image));
  const manifest = JSON.parse(await readFile(path.join(result.body.folder, 'edit-manifest.json'), 'utf8')); assert.equal(manifest.assets.length, 1); assert.equal(manifest.rendering.status, 'not-started');
});

test('local server rejects foreign origin, missing token, and sensitive file paths', async t => {
  const app = await fixture(t);
  let response = await fetch(app.base + '/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(response.status, 403);
  response = await fetch(app.base + '/api/bootstrap', { headers: { Origin: 'https://untrusted.example' } }); assert.equal(response.status, 403);
  const foreignHostStatus = await new Promise((resolve, reject) => { const req = http.get(app.base + '/api/bootstrap', { headers: { Host: 'untrusted.example' } }, result => { result.resume(); resolve(result.statusCode); }); req.on('error', reject); }); assert.equal(foreignHostStatus, 403);
  for (const route of ['/.env.local', '/local-config.json', '/api/projects/%2fsecret', '/exports/project/export-1/%5c..%5c.env.local']) {
    response = await fetch(app.base + route); assert.ok([400, 404].includes(response.status), route);
  }
});

test('asset reassignment preserves the file, checks revision, and supports project-wide assets', async t => {
  const app = await fixture(t);
  const { body: project } = await app.request('/api/projects', 'POST', { title: 'Reassign', duration: 10, shotCount: 2 });
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
  const upload = await fetch(`${app.base}/api/projects/${project.id}/assets?kind=image&name=reference.png`, { method: 'POST', headers: { 'X-Workflow-Token': app.bootstrap.token, 'Content-Type': 'image/png' }, body: image });
  let current = await upload.json(); const asset = current.assets[0];
  assert.equal(asset.shotId, '');
  const route = `/api/projects/${project.id}/assets/${asset.id}`;
  let result = await app.request(route, 'PATCH', { revision: project.revision, shotId: current.shots[0].id }); assert.equal(result.status, 409);
  result = await app.request(route, 'PATCH', { revision: current.revision, shotId: 'missing-shot' }); assert.equal(result.status, 400);
  result = await app.request(route, 'PATCH', { revision: current.revision, shotId: current.shots[0].id }); assert.equal(result.status, 200); current = result.body;
  assert.equal(current.assets[0].shotId, current.shots[0].id); assert.equal(current.assets[0].path, asset.path); assert.equal(current.reviews.assets, false);
  const media = await fetch(app.base + current.assets[0].url); assert.deepEqual(Buffer.from(await media.arrayBuffer()), image);
  result = await app.request(route, 'PATCH', { revision: current.revision, shotId: '' }); assert.equal(result.status, 200); assert.equal(result.body.assets[0].shotId, '');
  const saved = await app.request(`/api/projects/${project.id}`); assert.equal(saved.body.assets[0].shotId, ''); assert.equal(saved.body.revision, result.body.revision);
});
