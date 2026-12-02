import test from 'node:test';
import assert from 'node:assert/strict';
import { createVolcengineCatalog, queryArk } from '../lib/volcengine-models.mjs';

const item = (id, Status = 'Running') => ({ Id: `ep-${id}`, Name: `Endpoint ${id}`, Status, ModelReference: { FoundationModel: { Name: 'Test model', ModelVersion: 'v1' } } });
function fixture(query) {
  let stored; let queue = Promise.resolve();
  const service = createVolcengineCatalog({ workflowDir: '.', query,
    atomic: async (file, value) => { stored = JSON.parse(value); },
    readJson: async (file, fallback) => structuredClone(stored || fallback),
    locked: action => { const next = queue.then(action); queue = next.catch(() => {}); return next; }
  });
  return service;
}
const credentials = { accessKey: 'test-ak', secretKey: 'test-sk' };

test('official endpoints paginate, sanitize, retain blank credentials and isolate scopes', async () => {
  const pages = [];
  const service = fixture(async (connection, body) => {
    pages.push(body); assert.equal(connection.secretKey, credentials.secretKey);
    return { TotalCount: 2, Items: [item(body.PageNumber, body.PageNumber === 1 ? 'Running' : 'Stopped')] };
  });
  await service.update(credentials);
  const result = await service.sync();
  assert.deepEqual(pages.map(p => p.PageNumber), [1, 2]);
  assert.equal(result.models[0].version, 'v1');
  assert.equal(result.models[1].availability, 'unavailable');
  assert.ok(!JSON.stringify(result).includes('test-sk'));
  assert.ok(!JSON.stringify(result).includes('test-ak'));
  assert.equal((await service.update({ accessKey: '', secretKey: '' })).models.length, 2);
  await assert.rejects(service.validate({ protocol: 'jimeng-mcp' }, 'ep-2'), /尚未就绪/);
  await service.validate({ protocol: 'media-json' }, 'ep-2');
  await assert.rejects(service.validate({ modelCatalog: 'volcengine' }, 'ep-2'), /尚未就绪/);
  assert.equal((await service.update({ projectName: 'another-project' })).models.length, 0);
  assert.equal((await service.update({ clearCredentials: true })).hasCredentials, false);
  await assert.rejects(service.sync(), /AK 和 SK/);
});

test('partial failures preserve previous cache; credential changes discard in-flight results', async () => {
  let mode = 'ok'; let release; let started;
  const service = fixture(async () => {
    if (mode === 'bad') return { Items: [] };
    if (mode === 'slow') { started(); await new Promise(resolve => { release = resolve; }); }
    return { TotalCount: 1, Items: [item(1)] };
  });
  await service.update(credentials); await service.sync();
  mode = 'bad'; await assert.rejects(service.sync(), /格式无效/);
  assert.equal((await service.publicState()).models.length, 1);
  mode = 'slow'; const ready = new Promise(resolve => { started = resolve; });
  const pending = service.sync(); await ready;
  await service.update({ ...credentials, accessKey: 'another-ak' }); release();
  await assert.rejects(pending, /配置已更改/);
  assert.equal((await service.publicState()).models.length, 0);
});

test('official signer sends only a signed read-only ListEndpoints request and redacts failures', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(new URL(url).host, 'ark.cn-beijing.volcengineapi.com');
    assert.equal(new URL(url).searchParams.get('Action'), 'ListEndpoints');
    assert.match(init.headers.Authorization, /^HMAC-SHA256 Credential=test-ak\//);
    assert.ok(init.headers['X-Content-Sha256']);
    assert.ok(!init.headers.Authorization.includes('test-sk'));
    assert.equal(init.redirect, 'error');
    return new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: 'AccessDenied', Message: 'test-sk' } } }), { status: 403 });
  };
  await assert.rejects(queryArk({ ...credentials, region: 'cn-beijing' }, { PageNumber: 1, PageSize: 100 }), error => /鉴权失败/.test(error.message) && !error.message.includes('test-sk'));
  assert.equal(calls, 1);
  globalThis.fetch = async () => { throw new Error('test-sk'); };
  await assert.rejects(queryArk({ ...credentials, region: 'cn-beijing' }, {}), /网络超时或响应无效/);
});
