import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { describeJimengMcp, runJimengMcp, validateJimengScript } from '../lib/jimeng-mcp.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');

async function fixture(t, mode = 'success') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jimeng-bridge-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'fake-mcp.mjs');
  const trace = path.join(root, 'trace.jsonl');
  const source = `
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const mode = ${JSON.stringify(mode)};
const root = ${JSON.stringify(root)};
const trace = ${JSON.stringify(trace)};
const png = Buffer.from(${JSON.stringify(png.toString('base64'))}, 'base64');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  fs.appendFileSync(trace, JSON.stringify({ method: message.method, pid: process.pid }) + '\\n');
  if (mode === 'timeout') return;
  if (mode === 'exit') return process.exit(2);
  if (mode === 'malformed') return process.stdout.write('secret-invalid-protocol\\n');
  if (mode === 'flood') return process.stderr.write('s'.repeat(1100000));
  if (message.method === 'initialize') return reply(message.id, { serverInfo: { name: 'secret-server-name' } });
  if (message.method === 'tools/list') return reply(message.id, { tools: [{ name: mode === 'missing-tool' ? 'other_tool' : 'generate_image' }] });
  if (message.method !== 'tools/call') return;
  const args = message.params.arguments;
  if (mode === 'tool-error') return reply(message.id, { isError: true, content: [{ type: 'text', text: 'secret-from-provider-body' }] });
  if (mode === 'rpc-error') return send({ id: message.id, error: { code: -1, message: 'secret-from-provider-body' } });
  const output = process.env.JIMENG_OUTPUT_DIR;
  if (!output) throw new Error('Output directory was not overridden');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(root, 'metadata.json'), JSON.stringify({ args, output, key: process.env.ARK_API_KEY, baseUrl: process.env.ARK_BASE_URL, model: process.env.ARK_MODEL }));
  if (mode === 'wrong-image') fs.writeFileSync(path.join(output, 'result.png'), 'not an image');
  else if (mode === 'outside-image') fs.writeFileSync(path.join(root, 'outside.png'), png);
  else if (mode !== 'no-image') fs.writeFileSync(path.join(output, 'result.not-png'), png);
  reply(message.id, { content: [{ type: 'text', text: path.join(root, 'outside.png') }] });
});
`;
  await writeFile(script, source);
  const profile = { protocol: 'jimeng-mcp', mcpScript: script, model: '', endpoint: '' };
  const outputRoot = path.join(root, 'project', 'src', 'generated');
  const traceEntries = async () => (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { root, script, profile, outputRoot, traceEntries };
}

test('probe only initializes and lists tools, returns safe metadata, and closes the process', async t => {
  const app = await fixture(t);
  const result = await describeJimengMcp({ profile: app.profile });
  assert.deepEqual(result, { connected: true, protocol: 'jimeng-mcp', tools: ['generate_image'] });
  const entries = await app.traceEntries();
  assert.deepEqual(entries.map(item => item.method), ['initialize', 'notifications/initialized', 'tools/list']);
  assert.throws(() => process.kill(entries[0].pid, 0));
  assert.ok(!(await readdir(app.root)).includes('project'));
});

test('generation overrides output per job, validates image magic, and forwards explicit arguments', async t => {
  const app = await fixture(t);
  const profile = { ...app.profile, endpoint: 'https://example.com/api/v3', model: 'replaceable-model' };
  const input = { prompt: 'A "quoted" prompt\n中文', aspectRatio: '9:16', image: `data:image/png;base64,${png.toString('base64')}`, seed: 123 };
  const first = await runJimengMcp({ profile, apiKey: 'fake-private-key', input, outputRoot: app.outputRoot });
  assert.deepEqual(first.buffer, png);
  assert.equal(first.mime, 'image/png');
  assert.equal(first.ext, '.png');
  assert.equal(path.dirname(path.dirname(first.filename)), await import('node:fs/promises').then(fs => fs.realpath(app.outputRoot)));
  const metadata = JSON.parse(await readFile(path.join(app.root, 'metadata.json'), 'utf8'));
  assert.deepEqual(metadata.args, { prompt: input.prompt, size: '9:16', image: input.image, seed: 123, model: 'replaceable-model' });
  assert.equal(metadata.key, 'fake-private-key');
  assert.equal(metadata.baseUrl, 'https://example.com/api/v3');
  assert.equal(metadata.model, 'replaceable-model');
  assert.equal(metadata.output, path.dirname(first.filename));
  const second = await runJimengMcp({ profile: app.profile, input: { prompt: 'Another image', size: '2048x2048' }, outputRoot: app.outputRoot });
  assert.notEqual(first.filename, second.filename);
  const defaultMetadata = JSON.parse(await readFile(path.join(app.root, 'metadata.json'), 'utf8'));
  assert.equal(Object.hasOwn(defaultMetadata.args, 'model'), false);
  assert.equal(defaultMetadata.key, process.env.ARK_API_KEY);
  assert.equal(defaultMetadata.baseUrl, process.env.ARK_BASE_URL);
  assert.equal(defaultMetadata.model, process.env.ARK_MODEL);
  const entries = await app.traceEntries();
  assert.equal(entries.filter(item => item.method === 'tools/call').length, 2);
  for (const pid of new Set(entries.map(item => item.pid))) assert.throws(() => process.kill(pid, 0));
});

test('generation ignores MCP text paths and rejects missing or non-image files', async t => {
  for (const mode of ['outside-image', 'wrong-image', 'no-image']) {
    const app = await fixture(t, mode);
    await assert.rejects(runJimengMcp({ profile: app.profile, input: { prompt: 'Test' }, outputRoot: app.outputRoot }), /without a valid image/);
  }
});

test('MCP tool errors and protocol failures never expose raw server text', async t => {
  for (const mode of ['tool-error', 'rpc-error', 'malformed', 'missing-tool', 'exit', 'flood']) {
    const app = await fixture(t, mode);
    await assert.rejects(runJimengMcp({ profile: app.profile, input: { prompt: 'Test' }, outputRoot: app.outputRoot, timeoutMs: 5000 }), error => {
      assert.equal(error.status, 502);
      assert.ok(!error.message.includes('secret'));
      assert.ok(error.message.length < 250);
      return true;
    });
    const entries = await app.traceEntries();
    assert.throws(() => process.kill(entries[0].pid, 0));
  }
});

test('timeout closes the child and explains submission may be uncertain', async t => {
  const app = await fixture(t, 'timeout');
  const start = Date.now();
  await assert.rejects(describeJimengMcp({ profile: app.profile, timeoutMs: 500 }), /timed out/);
  assert.ok(Date.now() - start < 5000);
  const entries = await app.traceEntries();
  assert.throws(() => process.kill(entries[0].pid, 0));
});

test('invalid scripts and reference images are rejected before starting MCP', async t => {
  const app = await fixture(t);
  for (const filename of ['relative.js', path.join(app.root, 'server.cmd'), app.script + '\n']) assert.throws(() => validateJimengScript(filename));
  await assert.rejects(describeJimengMcp({ profile: { mcpScript: path.join(app.root, 'missing.js') } }), /does not exist/);
  await mkdir(path.join(app.root, 'directory.js'));
  await assert.rejects(describeJimengMcp({ profile: { mcpScript: path.join(app.root, 'directory.js') } }), /does not exist/);
  for (const input of [
    { prompt: '' },
    { prompt: 'Test', image: 'https://example.com/image.png' },
    { prompt: 'Test', image: 'data:image/png;base64,bm90IGFuIGltYWdl' },
    { prompt: 'Test', size: '../bad-size' },
    { prompt: 'Test', seed: 1.5 }
  ]) await assert.rejects(runJimengMcp({ profile: app.profile, input, outputRoot: app.outputRoot }), error => error.status === 400);
  assert.ok(!(await readdir(app.root)).includes('trace.jsonl'));
});
