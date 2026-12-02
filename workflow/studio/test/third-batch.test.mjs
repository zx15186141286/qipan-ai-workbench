import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../server.mjs';
import { pricingFor, estimateCost, costReport, budgetCheck } from '../lib/costs.mjs';

const pricing = { currency: 'CNY', unit: 'task', unitPrice: 2, models: [{ model: 'premium', unitPrice: 4 }] };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
async function fixture(t, { fail = 0, pause = 0 } = {}) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'cost-ledger-'));
  let calls = 0;
  const mock = http.createServer(async (req, res) => {
    for await (const chunk of req) { }
    calls++; if (pause) await delay(pause);
    res.writeHead(fail || 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ image: png.toString('base64') }));
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  let server, base, token;
  const start = async () => { server = await createServer({ workspace }); await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; ({ token } = await (await fetch(base + '/api/bootstrap')).json()); };
  const stop = async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); };
  await start();
  t.after(async () => { await stop(); mock.closeAllConnections(); await new Promise(r => mock.close(r)); await rm(workspace, { recursive: true, force: true, maxRetries: 10 }); });
  const request = async (url, method = 'GET', body) => {
    const res = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const profile = { id: 'image', name: 'Test images', capability: 'image', protocol: 'media-json', endpoint: `http://127.0.0.1:${mock.address().port}`, requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' }, model: 'standard', resultType: 'base64', resultPath: 'image', pricing };
  assert.equal((await request('/api/config', 'PUT', { profiles: [profile] })).status, 200);
  const p = (await request('/api/projects', 'POST', { duration: 5, shotCount: 1 })).body;
  const route = `/api/projects/${p.id}`;
  const input = { operationId: 'one', capability: 'image', profileId: 'image', shotId: 'shot-01', prompt: 'test' };
  const submit = extra => request(route + '/jobs', 'POST', { ...input, ...extra });
  const budget = async amount => { const p = (await request(route)).body; p.workflow.budget = amount; assert.equal((await request(route, 'PUT', p)).status, 200); };
  return { request, route, profile, input, submit, budget, calls: () => calls, restart: async () => { await stop(); await start(); } };
}

test('model prices, quantities, unknown prices and currency guards are explicit', () => {
  assert.equal(estimateCost({ id: 'p', pricing }, { model: 'premium' }).amount, 4);
  assert.equal(estimateCost({ id: 'p', pricing: { ...pricing, unit: 'second', unitPrice: .3 } }, { model: 'standard', duration: 5 }).amount, 1.5);
  assert.equal(estimateCost({ id: 'p', pricing: { ...pricing, unit: 'character', unitPrice: 10 } }, { model: 'standard', prompt: '你好' }).amount, .02);
  assert.equal(estimateCost({ id: 'p' }, {}).amount, null);
  assert.throws(() => pricingFor({ ...pricing, unitPrice: -1 }));
  const p = { workflow: { budget: 10, currency: 'CNY', costs: [] } };
  assert.equal(budgetCheck(p, [], [{ amount: null }]).allowed, false);
  assert.equal(budgetCheck(p, [], [{ amount: 1, currency: 'USD' }]).allowed, false);
  assert.equal(costReport(p, [{ id: 'legacy', status: 'uncertain' }]).unknown, 1);
});

test('concurrent requests reserve budget atomically; duplicate operation and imports never add costs', async t => {
  const a = await fixture(t, { pause: 100 }); await a.budget(3);
  const quote = (await a.request(a.route + '/estimate', 'POST', a.input)).body;
  assert.equal(quote.allowed, true); assert.equal(quote.estimates[0].amount, 2);
  const results = await Promise.all([a.submit(), a.submit({ operationId: 'two' })]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]); assert.equal(a.calls(), 1);
  const job = results.find(r => r.status === 201).body.job;
  await a.submit({ operationId: job.operationId });
  await a.request(`${a.route}/jobs/${job.id}/import`, 'POST', {});
  await a.request(`${a.route}/jobs/${job.id}/import`, 'POST', {});
  let report = (await a.request(a.route + '/costs')).body;
  assert.equal(report.entries.length, 1); assert.equal(report.estimated, 2); assert.equal(report.committed, 2);
  await a.request(`${a.route}/jobs/${job.id}`, 'DELETE'); await a.restart();
  report = (await a.request(a.route + '/costs')).body;
  assert.equal(report.entries[0].deleted, true); assert.equal(report.committed, 2); assert.equal(a.calls(), 1);
  const exported = await a.request(a.route + '/export', 'POST', {});
  const ledger = JSON.parse(await readFile(path.join(exported.body.folder, 'cost-ledger.json'), 'utf8'));
  assert.equal(ledger.estimated, 2);
});

test('502 holds budget until reconciliation; actual cost persists and stale edits are rejected', async t => {
  const a = await fixture(t, { fail: 502 }); await a.budget(3);
  const { body: { job } } = await a.submit(); assert.equal(job.status, 'uncertain');
  assert.equal((await a.submit({ operationId: 'two' })).status, 409);
  let report = (await a.request(a.route + '/costs')).body;
  assert.equal(report.reserved, 2);
  const data = { amount: 0, currency: 'CNY', note: '后台确认未扣费', updatedAt: report.entries[0].updatedAt };
  assert.equal((await a.request(`${a.route}/costs/${job.id}`, 'PATCH', data)).status, 200);
  assert.equal((await a.request(`${a.route}/costs/${job.id}`, 'PATCH', data)).status, 409);
  await a.restart(); report = (await a.request(a.route + '/costs')).body;
  assert.equal(report.committed, 0); assert.equal(report.entries[0].status, 'confirmed');
  assert.equal((await a.submit({ operationId: 'two' })).status, 201); assert.equal(a.calls(), 2);
});

test('rejected submission releases budget; missing prices block only when budget enabled', async t => {
  const a = await fixture(t, { fail: 401 }); await a.budget(2);
  await a.submit(); assert.equal((await a.request(a.route + '/costs')).body.committed, 0);
  a.profile.pricing = null; await a.request('/api/config', 'PUT', { profiles: [a.profile] });
  assert.equal((await a.submit({ operationId: 'no-price' })).status, 409); assert.equal(a.calls(), 1);
  await a.budget(0); assert.equal((await a.submit({ operationId: 'no-price' })).status, 201);
});

test('snapshot prices remain stable after configuration changes and follow-up reservations transfer once', async t => {
  const a = await fixture(t); await a.submit({ model: 'premium' });
  a.profile.pricing = { ...pricing, unitPrice: 90, models: [] }; await a.request('/api/config', 'PUT', { profiles: [a.profile] });
  assert.equal((await a.request(a.route + '/costs')).body.estimated, 4);
  const p = { workflow: { budget: 5, currency: 'CNY', costs: [] } };
  const estimate = { amount: 2, currency: 'CNY' }, followup = { amount: 3, currency: 'CNY' };
  const parent = { id: 'voice', title: 'voice', status: 'imported', cost: { estimate, followup } };
  assert.equal(costReport(p, [parent]).committed, 5);
  assert.equal(budgetCheck(p, [parent], [followup], { parentJobId: 'voice' }).allowed, true);
  assert.equal(costReport(p, [parent, { id: 'child', parentJobId: 'voice', status: 'submitting', cost: { estimate: followup } }]).committed, 5);
});
