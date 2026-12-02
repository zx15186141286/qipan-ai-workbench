import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { mcpGenerationRequest, runMcpGeneration, hailuoResult, decodeMcpResult } from '../lib/mcp-generation.mjs';
import { profilesFor } from '../lib/media-profiles.mjs';
import { createServer } from '../server.mjs';

const hailuo = capability => profilesFor([{ id: 'hailuo', protocol: 'hailuo-mcp', mcpAdapter: 'native', mcpConfig: '/test/cordis.yml', capability, model: capability === 'image' ? 'MiniMax-H3-Image' : capability === 'voice' ? 'speech-2.8-hd' : 'MiniMax-Hailuo-2.3' }])[0];
const vidu = capability => profilesFor([{ id: 'vidu', protocol: 'vidu-mcp', mcpAdapter: 'native', mcpConfig: '/test/cordis.yml', capability, model: capability === 'image' ? '3.2_image_2_5_fast' : '3.2' }])[0];
const input = { model: '3.2', prompt: 'test', duration: 6, aspectRatio: '16:9' };
const ok = data => ({ ok: true, data });

test('model switch changes MCP parameters and incompatible modes fail before submission', () => {
  for (const capability of ['video', 'action', 'effects']) {
    const p = vidu(capability);
    assert.equal(p.models.length, 8);
    assert.equal(mcpGenerationRequest(p, { ...input, model: '3.1' }).args.model_version, '3.1');
    assert.throws(() => mcpGenerationRequest(p, { ...input, model: '3.4' }), /参考图片/);
    assert.equal(mcpGenerationRequest(p, { ...input, model: '3.4', image: 'data' }).args.type, 'img2video');
    assert.throws(() => mcpGenerationRequest(p, { ...input, model: '3.0' }), /时长/);
  }
  assert.equal(mcpGenerationRequest(hailuo('image'), { ...input, model: 'MiniMax-H3-Image', image: 'data' }).tool, 'image_edit');
  assert.throws(() => mcpGenerationRequest(hailuo('image'), { ...input, model: 'image-01', image: 'data' }), /不支持参考/);
  assert.throws(() => mcpGenerationRequest(hailuo('video'), { ...input, model: 'I2V-01' }), /需要参考/);
  assert.throws(() => mcpGenerationRequest(hailuo('video'), { ...input, model: 'MiniMax-Hailuo-02', duration: 5 }), /6 或 10/);
  assert.equal(mcpGenerationRequest(hailuo('voice'), { ...input, model: 'speech-2.8-hd' }).args.text, 'test');
});

test('Vidu quotes exact parameters, refuses insufficient credits and never submits twice', async () => {
  const calls = [];
  const p = vidu('video');
  const insufficient = async (tool, args) => { calls.push({ tool, args }); return ok({ can_submit: false, cost_credits: 40, current_credits: 20 }); };
  await assert.rejects(runMcpGeneration(p, input, false, '', insufficient), /40.*20/);
  assert.deepEqual(calls.map(c => c.tool), ['quote_generation']);
  calls.length = 0;
  const call = async (tool, args) => { calls.push({ tool, args }); return tool === 'quote_generation' ? ok({ can_submit: true }) : ok({ id: '1234567890123456789' }); };
  const submitted = await runMcpGeneration(p, input, false, '', call);
  assert.equal(submitted.id, '1234567890123456789');
  assert.deepEqual(calls.map(c => c.tool), ['quote_generation', 'generate']);
  assert.deepEqual(calls[0].args, calls[1].args);
  assert.equal('schedule_mode' in calls[0].args, false);
  await assert.rejects(runMcpGeneration(p, input, false, '', async () => ({ ok: false })), /未确认/);
});

test('Vidu uploads reference bytes, waits for ready URI and uses creation ID to download', async () => {
  const calls = [];
  const image = 'data:image/png;base64,aGVsbG8=';
  const call = async (tool, args) => {
    calls.push({ tool, args });
    return ok({ prepare_upload: { upload_id: '77', put_url: 'https://storage.example/upload?token=signed', headers: { 'x-upload': 'test' } }, complete_upload: {}, get_upload_status: { state: 'ready', uri: 'ssupload:?id=88' }, quote_generation: { can_submit: true }, generate: { id: '99' }, get_task: { state: 'success', creations: [{ id: '111' }] }, get_download_info: { creation: { download_uri: 'https://storage.example/result.mp4?token=signed' } } }[tool]);
  };
  const upload = async (url, options) => {
    assert.equal(url, 'https://storage.example/upload?token=signed');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.body.toString(), 'hello');
    return new Response('', { headers: { ETag: 'actual-etag' } });
  };
  await runMcpGeneration(vidu('video'), { ...input, image }, false, '', call, upload);
  assert.deepEqual(calls.find(c => c.tool === 'complete_upload').args, { upload_id: '77', etag: 'actual-etag', kind: 'image' });
  assert.deepEqual(calls.find(c => c.tool === 'generate').args.images, ['ssupload:?id=88']);
  calls.length = 0;
  const result = await runMcpGeneration(vidu('video'), { jobId: '99' }, true, '', call);
  assert.equal(result.status, 'ready');
  assert.deepEqual(calls, [{ tool: 'get_task', args: { id: '99' } }, { tool: 'get_download_info', args: { id: '111' } }]);
});

test('MiniMax text responses normalize task states and resolve actual files without parsing Python repr', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mcp-results-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'generated.jpg'), 'image');
  const result = decodeMcpResult({ content: [{ type: 'text', text: 'Success. Images saved as: [WindowsPath(...) ]' }] });
  assert.equal((await hailuoResult(result, root, 'image')).file, path.join(root, 'generated.jpg'));
  assert.deepEqual(await hailuoResult({ text: 'Success. Video generation task submitted: Task ID: 12345. Please use query' }, root, 'video'), { id: '12345', status: 'pending' });
  assert.deepEqual(await hailuoResult({ text: 'Video generation task is still processing: Task ID: 12345' }, root, 'video', true), { status: 'pending' });
  assert.deepEqual(await hailuoResult({ text: 'Video generation FAILED for task_id: 12345' }, root, 'video', true), { status: 'failed' });
  await assert.rejects(hailuoResult({ text: 'Failed to generate images: invalid api key' }, root, 'image'), /未返回成功/);
  assert.throws(() => decodeMcpResult({ isError: true, content: [] }), /MCP 工具返回错误/);
});

test('workbench submits selected Vidu model over MCP, polls original task and keeps operation identity', async t => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'mcp-workbench-'));
  const calls = [];
  let credits = true;
  let quoteCost = 40, increaseQuote = false;
  const mock = http.createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    const chunks = []; for await (const c of req) chunks.push(c);
    const message = JSON.parse(Buffer.concat(chunks));
    if (message.id === undefined) { res.writeHead(202); res.end(); return; }
    let result;
    if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-vidu', version: '1.0' } };
    else if (message.method === 'tools/call') {
      const { name, arguments: args } = message.params; calls.push({ name, args });
      const data = name === 'quote_generation' ? { can_submit: credits, cost_credits: quoteCost, current_credits: credits ? 100 : 20 } : name === 'generate' ? { id: '12345' } : name === 'get_task' ? { state: 'success', creations: [{ id: '67890' }] } : { creation: { download_uri: 'https://media.example/video.mp4?token=signed' } };
      if (name === 'quote_generation' && increaseQuote) quoteCost += 40;
      result = { content: [{ type: 'text', text: JSON.stringify(ok(data)) }] };
    } else result = {};
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const server = await createServer({ workspace });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); mock.closeAllConnections(); await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]); await rm(workspace, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Workflow-Token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const configFile = path.join(workspace, 'mcp.yml');
  await writeFile(configFile, JSON.stringify({ serverName: 'vidu', url: `http://127.0.0.1:${mock.address().port}/mcp`, headers: { Authorization: 'Token test-local-only' } }));
  assert.equal((await request('/api/config', 'PUT', { profiles: [{ ...vidu('video'), mcpConfig: configFile }] })).status, 200);
  const project = (await request('/api/projects', 'POST', { title: 'MCP test', brief: { duration: 6, shotCount: 1 } })).data;
  const route = `/api/projects/${project.id}/jobs`;
  const body = { operationId: 'one', capability: 'video', model: '3.1', prompt: 'test', duration: 5 };
  const submitted = (await request(route, 'POST', body)).data.job;
  assert.equal(submitted.status, 'pending');
  assert.equal(submitted.model, '3.1');
  assert.equal(calls.find(c => c.name === 'generate').args.duration, 5);
  assert.equal(calls.find(c => c.name === 'generate').args.model_version, '3.1');
  await request(route, 'POST', body);
  assert.equal(calls.filter(c => c.name === 'generate').length, 1);
  const polled = (await request(`${route}/${submitted.id}/poll`, 'POST', {})).data.job;
  assert.equal(polled.status, 'ready');
  assert.equal(polled.hasResult, true);
  assert.deepEqual(calls.find(c => c.name === 'get_task').args, { id: '12345' });
  assert.deepEqual(calls.find(c => c.name === 'get_download_info').args, { id: '67890' });
  credits = false;
  const refused = (await request(route, 'POST', { ...body, operationId: 'two' })).data.job;
  assert.equal(refused.status, 'failed');
  assert.match(refused.error, /40.*20/);
  assert.equal(calls.filter(c => c.name === 'generate').length, 1);
  assert.equal(refused.cost.released, true);

  credits = true;
  assert.equal((await request('/api/config', 'PUT', { profiles: [{ ...vidu('video'), mcpConfig: configFile, pricing: { source: 'mcp' }, scheduleMode: 'normal' }] })).status, 200);
  const priced = (await request('/api/projects', 'POST', { title: 'Quoted budget', duration: 5, shotCount: 1 })).data;
  priced.workflow.budget = 50; priced.workflow.currency = 'CREDIT';
  await request(`/api/projects/${priced.id}`, 'PUT', priced);
  const pricedRoute = `/api/projects/${priced.id}`;
  const quote = await request(pricedRoute + '/estimate', 'POST', { ...body, inputMode: 'image' });
  assert.equal(quote.status, 200); assert.equal(quote.data.estimates[0].amount, 40);
  assert.equal(quote.data.estimates[0].source, 'mcp');
  assert.equal(calls.at(-1).args.type, 'img2video'); assert.equal(calls.at(-1).args.transition, 'pro');
  assert.equal(calls.at(-1).args.schedule_mode, 'normal'); assert.equal(calls.at(-1).args.images, undefined);
  assert.equal(calls.filter(c => c.name === 'generate').length, 1);
  increaseQuote = true;
  const changed = (await request(pricedRoute + '/jobs', 'POST', body)).data.job;
  assert.equal(changed.status, 'failed'); assert.equal(changed.cost.released, true);
  assert.match(changed.error, /超过剩余预算/);
  assert.equal(calls.filter(c => c.name === 'generate').length, 1);
  assert.equal((await request(pricedRoute + '/costs')).data.committed, 0);
  increaseQuote = false; quoteCost = 40;
  const accepted = (await request(pricedRoute + '/jobs', 'POST', { ...body, operationId: 'accept' })).data.job;
  assert.equal(accepted.status, 'pending'); assert.equal(accepted.cost.estimate.amount, 40);
  assert.equal((await request(pricedRoute + '/costs')).data.committed, 40);
  assert.equal((await request(pricedRoute + '/jobs', 'POST', { ...body, operationId: 'over-budget' })).status, 409);
  assert.equal(calls.filter(c => c.name === 'generate').length, 2);
  quoteCost = null;
  assert.equal((await request(pricedRoute + '/estimate', 'POST', body)).status, 502);
});
