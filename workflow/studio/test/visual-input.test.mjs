import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from '../server.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 0, 0, 0, 1]);
async function fixture(t) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'visual-input-'));
  const requests = [];
  const mock = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result: (req.url === '/video' ? mp4 : png).toString('base64') }));
  });
  const server = await createServer({ workspace });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method = 'GET', body) => {
    const res = await fetch(base + route, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const project = (await request('/api/projects', 'POST', { title: 'Three seconds', brief: { duration: 3, shotCount: 1 } })).body;
  const route = `/api/projects/${project.id}`;
  const upload = async (kind, bytes) => {
    const response = await fetch(base + route + `/assets?kind=${kind}&shotId=shot-01&name=reference`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: bytes });
    assert.equal(response.status, 201); return (await response.json()).assets.at(-1).id;
  };
  const profile = (capability, template) => ({ id: capability, capability, name: capability, protocol: 'media-json', endpoint: `http://127.0.0.1:${mock.address().port}/${capability === 'image' ? 'image' : 'video'}`, resultType: 'base64', resultPath: 'result', requestTemplate: template });
  return { request, project, route, upload, requests, profile, workspace };
}

test('image-driven generation sends uploaded bytes, supplies default instructions, and deduplicates', async t => {
  const app = await fixture(t);
  assert.equal(app.project.brief.duration, 3); assert.equal(app.project.shots[0].scene, '镜头1');
  assert.equal((await app.request('/api/projects', 'POST', { brief: { duration: 2 } })).status, 400);
  const referenceAssetId = await app.upload('image', png);
  await app.request('/api/config', 'PUT', { profiles: [app.profile('image', { prompt: '{{prompt}}', image: '{{image}}', raw: '{{imageBase64}}', duration: '{{duration}}' })] });
  const input = { capability: 'image', profileId: 'image', shotId: 'shot-01', inputMode: 'image', referenceAssetId, operationId: 'image-once' };
  const first = await app.request(app.route + '/jobs', 'POST', input);
  assert.equal(first.body.job.status, 'ready');
  await app.request(app.route + '/jobs', 'POST', input);
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].image, `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(app.requests[0].raw, png.toString('base64'));
  assert.equal(app.requests[0].duration, 3); assert.ok(app.requests[0].prompt.length > 0);
  const noImage = await app.request(app.route + '/jobs', 'POST', { ...input, operationId: 'no-image', referenceAssetId: '' });
  assert.equal(noImage.status, 400);
  await app.request('/api/config', 'PUT', { profiles: [app.profile('image', { prompt: '{{prompt}}' })] });
  assert.equal((await app.request(app.route + '/jobs', 'POST', { ...input, operationId: 'bad-template' })).status, 400);
  assert.equal(app.requests.length, 1);
  assert.equal((await app.request(app.route + '/jobs', 'POST', { ...input, referenceAssetId: '', inputMode: 'prompt', prompt: 'A landscape', operationId: 'text-only' })).body.job.status, 'ready');
});

test('video accepts both a first frame and source-video template input for effects', async t => {
  const app = await fixture(t);
  const referenceAssetId = await app.upload('image', png);
  const sourceVideoAssetId = await app.upload('video', mp4);
  await app.request('/api/config', 'PUT', { profiles: [app.profile('video', { image: '{{image}}', prompt: '{{prompt}}' }), app.profile('effects', { video: '{{videoBase64}}', prompt: '{{prompt}}' })] });
  const result = await app.request(app.route + '/jobs', 'POST', { capability: 'video', profileId: 'video', inputMode: 'image', referenceAssetId, operationId: 'first-frame' });
  assert.equal(result.body.job.status, 'ready');
  assert.ok(app.requests[0].image.startsWith('data:image/png;base64,'));
  const effects = await app.request(app.route + '/jobs', 'POST', { capability: 'effects', profileId: 'effects', sourceVideoAssetId, prompt: 'Add sparks', operationId: 'effects' });
  assert.equal(effects.body.job.status, 'ready');
  assert.equal(effects.body.job.sourceVideoAssetId, sourceVideoAssetId);
  assert.equal(app.requests[1].video, mp4.toString('base64'));
  assert.equal((await app.request(app.route + '/jobs', 'POST', { capability: 'video', profileId: 'video', sourceVideoAssetId, prompt: 'Add sparks', operationId: 'unsupported' })).status, 400);
  assert.equal(app.requests.length, 2);
});

test('skill library persists metadata and stages, updates and deletes without executing source', async t => {
  const app = await fixture(t);
  const source = '---\nname: Test Skill\ndescription: A short description\n---\n# Task\nProduce a video.';
  const saved = await app.request('/api/skills', 'POST', { source, stages: [6, 7] });
  assert.equal(saved.status, 201); assert.equal(saved.body.name, 'Test Skill');
  assert.equal(saved.body.description, 'A short description');
  assert.equal(saved.body.category, '视频制作');
  const listed = await app.request('/api/skills');
  assert.equal(listed.body.skills.find(s => s.id === saved.body.id).source, source);
  const disk = JSON.parse(await readFile(path.join(app.workspace, 'workflow/skill-library.json'), 'utf8'));
  assert.deepEqual(disk[0].stages, [6, 7]);
  assert.equal((await app.request('/api/skills', 'POST', { ...saved.body, description: 'Updated', category: '动作特效' })).status, 201);
  assert.equal((await app.request('/api/skills')).body.skills.find(s => s.id === saved.body.id).category, '动作特效');
  assert.equal((await app.request('/api/skills', 'POST', { source, category: 'Invalid category' })).status, 400);
  assert.equal((await app.request('/api/skills', 'POST', { source, stages: [99] })).status, 400);
  assert.equal((await app.request('/api/skills', 'POST', { source: '' })).status, 400);
  assert.equal((await app.request(`/api/skills/${saved.body.id}`, 'DELETE')).status, 200);
  assert.equal((await app.request('/api/skills')).body.skills.some(s => s.id === saved.body.id), false);
  assert.equal(app.requests.length, 0);
});

test('projects isolate drafts, assets, job adoption and export contents with a shared provider', async t => {
  const app = await fixture(t);
  const other = (await app.request('/api/projects', 'POST', { title: 'Independent project', brief: { duration: 3, shotCount: 1 } })).body;
  const otherRoute = `/api/projects/${other.id}`;
  const asset = await app.upload('image', png);
  let first = (await app.request(app.route)).body;
  first.script = 'Only in the first project';
  first.creationDrafts = { home: 'First home', image: 'First image', video: 'First video', mode: 'video' };
  first = (await app.request(app.route, 'PUT', first)).body;
  assert.equal((await app.request(otherRoute, 'PUT', { ...first, revision: other.revision })).status, 400);
  let second = (await app.request(otherRoute)).body;
  assert.equal(second.script, ''); assert.deepEqual(second.assets, []);
  assert.deepEqual(second.creationDrafts, { home: '', image: '', video: '', mode: 'image', selections: {} });
  second.creationDrafts = { image: 'Second image' };
  second = (await app.request(otherRoute, 'PUT', second)).body;
  assert.equal((await app.request(app.route)).body.creationDrafts.image, 'First image');
  const stored = JSON.parse(await readFile(path.join(app.workspace, 'projects', other.id, 'workflow-project.json'), 'utf8'));
  assert.equal(stored.creationDrafts.image, 'Second image');
  const foreignShot = { ...second.shots[0], firstFrameAssetId: asset };
  assert.equal((await app.request(otherRoute, 'PUT', { ...second, shots: [foreignShot] })).status, 400);
  assert.equal((await app.request(otherRoute + `/assets/${asset}`, 'DELETE')).status, 404);
  assert.equal((await app.request(`/media/${other.id}/${asset}`)).status, 404);
  await app.request('/api/config', 'PUT', { profiles: [app.profile('image', { image: '{{image}}', prompt: '{{prompt}}' })] });
  const input = { capability: 'image', profileId: 'image', prompt: 'An image', operationId: 'same-operation' };
  assert.equal((await app.request(otherRoute + '/jobs', 'POST', { ...input, referenceAssetId: asset })).status, 400);
  assert.equal(app.requests.length, 0);
  const job = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
  assert.equal(job.status, 'ready');
  assert.deepEqual((await app.request(otherRoute + '/jobs')).body.jobs, []);
  assert.equal((await app.request(otherRoute + `/jobs/${job.id}/import`, 'POST', {})).status, 404);
  assert.equal((await app.request(otherRoute + `/jobs/${job.id}/poll`, 'POST', {})).status, 404);
  const otherJob = (await app.request(otherRoute + '/jobs', 'POST', input)).body.job;
  assert.notEqual(otherJob.id, job.id); assert.equal(app.requests.length, 2);
  assert.equal((await app.request(otherRoute + '/render')).body.job, null);
  const exported = (await app.request(otherRoute + '/export', 'POST', {})).body;
  const manifest = JSON.parse(await readFile(path.join(exported.folder, 'edit-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.assets, []); assert.equal(manifest.title, 'Independent project');
});

test('per-task model override reaches provider and snapshot without modifying shared configuration', async t => {
  const app = await fixture(t);
  const profile = { ...app.profile('image', { model: '{{model}}', prompt: '{{prompt}}' }), model: 'model-a', models: ['model-a', 'model-b'] };
  const configured = await app.request('/api/config', 'PUT', { profiles: [profile] });
  assert.deepEqual(configured.body.profiles[0].models, ['model-a', 'model-b']);
  const input = { capability: 'image', profileId: 'image', model: 'model-b', prompt: 'Test', operationId: 'switch-model' };
  const result = await app.request(app.route + '/jobs', 'POST', input);
  assert.equal(result.body.job.model, 'model-b'); assert.equal(app.requests[0].model, 'model-b');
  assert.equal((await app.request('/api/bootstrap')).body.config.profiles[0].model, 'model-a');
  await app.request(app.route + '/jobs', 'POST', { ...input, model: 'model-c' });
  assert.equal(app.requests.length, 1);
  assert.equal((await app.request(app.route + '/jobs')).body.jobs[0].model, 'model-b');
  await app.request('/api/config', 'PUT', { profiles: [{ ...profile, requestTemplate: { model: 'fixed', prompt: '{{prompt}}' } }] });
  assert.equal((await app.request(app.route + '/jobs', 'POST', { ...input, operationId: 'unsupported-model' })).status, 400);
  assert.equal(app.requests.length, 1);
});
