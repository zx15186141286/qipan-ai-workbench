import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from '../server.mjs';
import { productionFor, workflowFor, validateSelections } from '../lib/workflow.mjs';
import { transcriptCaptions } from '../lib/speech.mjs';
import { inspectConnector } from '../lib/mcp-connectors.mjs';

async function fixture(t) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'workflow-v12-'));
  const server = await createServer({ workspace }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  async function request(url, method = 'GET', body) {
    const r = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  }
  async function upload(p, kind, bytes, shotId = 'shot-01') {
    const r = await fetch(`${base}/api/projects/${p.id}/assets?kind=${kind}&shotId=${shotId}&name=test`, { method: 'POST', headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.equal(r.status, 201); return r.json();
  }
  return { workspace, request, upload };
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
const wav = Buffer.from('RIFF0000WAVEfake-audio');

test('production follows aspect ratio, retains legacy output and rejects unsafe dimensions', () => {
  assert.deepEqual(productionFor(null, { aspectRatio: '16:9' }), { width: 1920, height: 1080, fps: 24, bitrateMbps: 8 });
  assert.equal(productionFor(null, { aspectRatio: '9:16' }, true).width, 720);
  assert.equal(productionFor(null, {}, true).fps, 30);
  assert.throws(() => productionFor({ width: 1081 }, {}));
  assert.throws(() => productionFor({ fps: NaN }, {}));
  assert.throws(() => workflowFor({ costs: [{ amount: -1 }] }));
  assert.equal(workflowFor().stages.length, 11);
  assert.throws(() => validateSelections([{ id: 's', selectedVisualId: 'a' }], [{ id: 'a', kind: 'image', shotId: 'other' }]));
  assert.equal(transcriptCaptions([{ text: '你好', start: .1, end: 1.1 }])[0].startMs, 100);
});

test('workflow persists locks, output, notes, budget and captions; renderer uses selected tracks', async t => {
  const app = await fixture(t);
  let { body: p } = await app.request('/api/projects', 'POST', { title: 'Workflow', duration: 5, shotCount: 1, aspectRatio: '16:9' });
  assert.equal(p.production.width, 1920);
  p = await app.upload(p, 'image', png); const lockedId = p.assets[0].id;
  p = await app.upload(p, 'image', png);
  p = await app.upload(p, 'audio', wav); const voiceId = p.assets.at(-1).id;
  p = (await app.request(`/api/projects/${p.id}/assets/${voiceId}`, 'PATCH', { revision: p.revision, shotId: 'shot-01', audioRole: 'voice' })).body;
  p = await app.upload(p, 'audio', wav); const sfxId = p.assets.at(-1).id;
  p.shots[0] = { ...p.shots[0], firstFramePrompt: 'A frame', subjectRef: ['hero', 'product'], audio: { sfx: null, bgm: 'continue' }, subjectAssetId: lockedId, firstFrameAssetId: lockedId, selectedVisualId: lockedId };
  p.workflow.stages[0] = { status: 'done', notes: 'Reference selected' };
  p.workflow.costs = [{ label: 'task-1', amount: 2.5 }];
  p.production = { width: 1280, height: 720, fps: 24, bitrateMbps: 10 };
  let r = await app.request(`/api/projects/${p.id}`, 'PUT', p); assert.equal(r.status, 200); p = r.body;
  assert.equal(p.shots[0].imagePrompt, 'A frame');
  assert.deepEqual(p.shots[0].audio, { sfx: null, bgm: 'continue' });
  assert.deepEqual(p.shots[0].subjectRef, ['hero', 'product']);
  assert.equal((await app.request(`/api/projects/${p.id}/assets/${lockedId}`, 'DELETE')).status, 409);
  assert.equal((await app.request(`/api/projects/${p.id}/assets/${lockedId}`, 'PATCH', { revision: p.revision, shotId: '' })).status, 409);
  r = await app.request(`/api/projects/${p.id}/captions`, 'POST', { revision: p.revision, shotId: 'shot-01', srt: '1\n00:00:00,200 --> 00:00:01,500\n你好\n' });
  assert.equal(r.status, 200); p = r.body;
  const { body: { plan } } = await app.request(`/api/projects/${p.id}/render/prepare`, 'POST', {});
  assert.equal(plan.shots[0].visual.id, lockedId);
  assert.equal(plan.shots[0].voice.id, voiceId); assert.equal(plan.shots[0].audio.id, sfxId);
  assert.equal(plan.fps, 24); assert.equal(plan.width, 1280); assert.equal(plan.bitrateMbps, 10);
  assert.equal(plan.shots[0].captions[0].startMs, 200);
  const exported = await app.request(`/api/projects/${p.id}/export`, 'POST', {});
  assert.equal(exported.status, 200);
  const data = JSON.parse(await readFile(path.join(exported.body.folder, 'workflow.json'), 'utf8'));
  assert.equal(data.workflow.costs[0].amount, 2.5);
  assert.match(await readFile(path.join(exported.body.folder, 'captions/imported.srt'), 'utf8'), /00:00:00,200/);
});

test('transcription uses selected shot audio, persists result and never repeats paid submission', async t => {
  let calls = 0;
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    assert.match(JSON.parse(body).audio, /^data:audio\/wav;base64,/); calls++;
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ words: [{ text: '你好', start: 0, end: 1 }] }));
  }); mock.listen(0, '127.0.0.1'); await once(mock, 'listening'); t.after(() => { mock.closeAllConnections(); mock.close(); });
  const app = await fixture(t);
  let { body: p } = await app.request('/api/projects', 'POST', { duration: 5, shotCount: 1 });
  p = await app.upload(p, 'audio', wav);
  const profile = { id: 'stt', name: 'STT', capability: 'transcription', protocol: 'transcription-json', endpoint: `http://127.0.0.1:${mock.address().port}/stt`, requestTemplate: { audio: '{{audio}}' }, resultPath: 'words' };
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [profile] })).status, 200);
  const input = { operationId: 'one-call', capability: 'transcription', shotId: 'shot-01', audioAssetId: p.assets[0].id, prompt: 'Transcribe' };
  let r = await app.request(`/api/projects/${p.id}/jobs`, 'POST', input); assert.equal(r.body.job.status, 'ready');
  const id = r.body.job.id;
  await app.request(`/api/projects/${p.id}/jobs`, 'POST', input); assert.equal(calls, 1);
  r = await app.request(`/api/projects/${p.id}/jobs/${id}/import`, 'POST', {});
  assert.equal(r.status, 200); assert.equal(r.body.project.shots[0].captions[0].text, '你好');
  p = r.body.project;
  p.shots[0].captions[0].text = '人工修订';
  p = (await app.request(`/api/projects/${p.id}`, 'PUT', p)).body;
  assert.equal(p.shots[0].captionsJobId, id);
  r = await app.request(`/api/projects/${p.id}/jobs/${id}/import`, 'POST', {});
  assert.equal(r.body.project.revision, p.revision);
  assert.equal(r.body.project.shots[0].captions[0].text, '人工修订');
});

test('Hailuo host changes cannot reuse credentials from its local configuration', async t => {
  const app = await fixture(t);
  const filename = path.join(app.workspace, 'hailuo.yml');
  await writeFile(filename, 'serverName: hailuo\ncommand: C:/tools/uvx.exe\nargs: [minimax-mcp]\nenv:\n  MINIMAX_API_KEY: test-local-key\n  MINIMAX_API_HOST: https://original.example\n');
  await assert.rejects(inspectConnector({ protocol: 'hailuo-mcp', mcpConfig: filename, endpoint: 'https://replacement.example' }, ''), /新服务的密钥/);
});

test('remote MCP submit and poll use persisted ID and reject changed connector configuration', async t => {
  let submissions = 0;
  const mock = http.createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let raw = ''; for await (const c of req) raw += c;
    const rpc = JSON.parse(raw);
    if (rpc.id === undefined) { res.writeHead(202).end(); return; }
    let result;
    if (rpc.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } };
    else if (rpc.method === 'tools/list') result = { tools: [{ name: 'submit', inputSchema: { type: 'object' } }, { name: 'query', inputSchema: { type: 'object' } }] };
    else { if (rpc.params.name === 'submit') submissions++; result = { content: [{ type: 'text', text: JSON.stringify(rpc.params.name === 'submit' ? { id: 'remote-1' } : { status: 'ready', url: 'https://example.com/video.mp4' }) }] }; }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  }); mock.listen(0, '127.0.0.1'); await once(mock, 'listening'); t.after(() => { mock.closeAllConnections(); mock.close(); });
  const app = await fixture(t);
  const filename = path.join(app.workspace, 'vidu.yml');
  const yaml = `serverName: vidu\ntransport: streamable-http\nurl: http://127.0.0.1:${mock.address().port}/mcp\n`;
  await writeFile(filename, yaml);
  const profile = { id: 'mcp', capability: 'video', protocol: 'vidu-mcp', mcpConfig: filename, mcpTool: 'submit', mcpPollTool: 'query', async: true, jobIdPath: 'id', statusPath: 'status', successValues: ['ready'], resultPath: 'url', pollTemplate: { id: '{{jobId}}' } };
  assert.equal((await app.request('/api/config', 'PUT', { profiles: [profile] })).status, 200);
  assert.equal((await app.request('/api/config/profiles/mcp/check', 'POST', {})).status, 200);
  const { body: p } = await app.request('/api/projects', 'POST', { duration: 5, shotCount: 1 });
  const input = { operationId: 'mcp-once', capability: 'video', shotId: 'shot-01', prompt: 'Scene' };
  let r = await app.request(`/api/projects/${p.id}/jobs`, 'POST', input);
  assert.equal(r.body.job.status, 'pending'); const id = r.body.job.id;
  assert.equal(r.body.job.providerJobId, 'remote-1');
  await app.request(`/api/projects/${p.id}/jobs`, 'POST', input); assert.equal(submissions, 1);
  await writeFile(filename, yaml + 'headers:\n  Authorization: Token changed\n');
  r = await app.request(`/api/projects/${p.id}/jobs/${id}/poll`, 'POST', {}); assert.match(r.body.job.error, /配置已变化/);
  await writeFile(filename, yaml);
  r = await app.request(`/api/projects/${p.id}/jobs/${id}/poll`, 'POST', {}); assert.equal(r.body.job.status, 'ready');
  assert.equal(submissions, 1);
});
