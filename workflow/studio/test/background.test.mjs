import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from '../server.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
async function fixture(t, respond) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'background-media-'));
  let release; const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const provider = http.createServer(async (req, res) => {
    for await (const chunk of req) { /* Consume the submitted request before holding the response. */ }
    calls++; await gate; respond(req, res);
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const server = await createServer({ workspace });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const boot = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (url, method = 'GET', body, background = false) => {
    const result = await fetch(base + url, { method, signal: AbortSignal.timeout(2000), headers: { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json', ...(background ? { Prefer: 'respond-async' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: result.status, body: await result.json() };
  };
  const project = (await request('/api/projects', 'POST', { title: '后台任务', duration: 5, shotCount: 1 })).body;
  await request('/api/config', 'PUT', { profiles: ['image', 'music', 'video'].map(capability => ({ id: capability, capability, endpoint: `http://127.0.0.1:${provider.address().port}/${capability}`, protocol: 'media-json', resultType: 'base64', resultPath: 'result' })) });
  const route = `/api/projects/${project.id}`;
  const settled = async () => {
    for (let n = 0; n < 100; n++) {
      const jobs = (await request(route + '/jobs')).body.jobs;
      if (jobs.every(job => job.status !== 'submitting')) return jobs;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Background tasks did not settle');
  };
  t.after(async () => { release(); await settled(); server.closeAllConnections(); provider.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => provider.close(resolve))]); await rm(workspace, { recursive: true, force: true }); });
  return { request, project, route, release, settled, workspace, calls: () => calls };
}

test('background acceptance precedes provider response; editing and project isolation survive completion', async t => {
  const app = await fixture(t, (req, res) => res.end(JSON.stringify({ result: png.toString('base64') })));
  const title = '角色 A · 夜景 <测试>';
  const input = { operationId: 'first-image', capability: 'image', prompt: 'portrait', title };
  const accepted = await app.request(app.route + '/jobs', 'POST', input, true);
  assert.equal(accepted.status, 202); assert.equal(accepted.body.job.status, 'submitting');
  const id = accepted.body.job.id;
  assert.equal((await app.request(`${app.route}/jobs/${id}`, 'DELETE')).status, 409);
  assert.equal((await app.request(app.route + '/jobs', 'POST', input, true)).body.job.id, id);
  const saved = (await app.request(app.route, 'PUT', { ...app.project, script: '等待生成时继续写脚本' })).body;
  assert.equal(saved.script, '等待生成时继续写脚本');
  assert.equal((await app.request(app.route + '/jobs')).body.jobs[0].status, 'submitting');
  const other = (await app.request('/api/projects', 'POST', { title: '另一个项目', duration: 5, shotCount: 1 })).body;
  assert.deepEqual((await app.request(`/api/projects/${other.id}/jobs`)).body.jobs, []);
  app.release(); const jobs = await app.settled();
  assert.equal(jobs[0].status, 'ready'); assert.equal(jobs[0].title, title); assert.equal(app.calls(), 1);
  assert.equal((await app.request(`/api/projects/${other.id}/jobs/${id}/import`, 'POST', {})).status, 404);
  const adopted = (await app.request(`${app.route}/jobs/${id}/import`, 'POST', {})).body;
  assert.equal(adopted.project.assets[0].name, title); assert.equal(adopted.project.assets[0].title, title);
  assert.equal(adopted.project.script, saved.script);
  const persisted = JSON.parse(await readFile(path.join(app.workspace, 'projects', app.project.id, 'generation-jobs.json')));
  assert.equal(persisted[0].title, title);
  assert.equal((await app.request(`/api/projects/${other.id}/jobs/${id}`, 'DELETE')).status, 404);
  assert.equal((await app.request(`${app.route}/jobs/${id}`, 'DELETE')).status, 200);
  assert.deepEqual((await app.request(app.route + '/jobs')).body.jobs, []);
  assert.equal((await app.request(app.route)).body.assets[0].id, adopted.job.assetId);
  assert.deepEqual(await readFile(path.join(app.workspace, 'projects', app.project.id, adopted.project.assets[0].path)), png);
  assert.equal((await app.request(`${app.route}/jobs/${id}/import`, 'POST', {})).status, 404);
  assert.equal((await app.request(app.route + '/jobs', 'POST', input, true)).body.job.id, id);
  assert.equal(app.calls(), 1);
});

test('background failures remain visible and repeated operation IDs never resubmit', async t => {
  const app = await fixture(t, (req, res) => { res.writeHead(500); res.end('upstream-private-data'); });
  const input = { operationId: 'failure', capability: 'video', prompt: 'test', title: '视频失败测试' };
  const job = (await app.request(app.route + '/jobs', 'POST', input, true)).body.job;
  app.release(); const jobs = await app.settled();
  assert.equal(jobs[0].status, 'uncertain'); assert.ok(!jobs[0].error.includes('upstream-private-data'));
  assert.equal((await app.request(app.route + '/jobs', 'POST', input, true)).body.job.id, job.id);
  assert.equal(app.calls(), 1);
});

test('audio titles and generated defaults are preserved without using titles as filesystem paths', async t => {
  const mp3 = Buffer.from('ID3-mock-audio');
  const app = await fixture(t, (req, res) => res.end(JSON.stringify({ result: mp3.toString('base64') })));
  const invalid = await app.request(app.route + '/jobs', 'POST', { operationId: 'long', capability: 'music', title: 'a'.repeat(161), prompt: 'music' }, true);
  assert.equal(invalid.status, 400);
  const first = (await app.request(app.route + '/jobs', 'POST', { operationId: 'music', capability: 'music', title: '../片尾配乐', prompt: 'music' }, true)).body.job;
  const second = (await app.request(app.route + '/jobs', 'POST', { operationId: 'music-two', capability: 'music', prompt: 'music' }, true)).body.job;
  assert.ok(second.title.includes('背景音乐')); assert.notEqual(first.title, second.title);
  app.release(); await app.settled();
  const asset = (await app.request(`${app.route}/jobs/${first.id}/import`, 'POST', {})).body.project.assets[0];
  assert.equal(asset.name, '../片尾配乐'); assert.match(asset.path, /^assets\/[a-f0-9-]+\.mp3$/);
});
