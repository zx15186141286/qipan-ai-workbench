import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../integrations/jimeng/membership-tools.cjs', import.meta.url), 'utf8');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.alloc(32); mp4.write('ftyp', 4);
const value = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;

async function fixture(t, failure = '') {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'member-cli-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const calls = [];
  const spawn = (_exe, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    queueMicrotask(() => {
      const flag = name => args[args.indexOf(name) + 1];
      const command = args.slice(0, 2).join(' ');
      const response = command === failure ? { ok: false, error: { message: 'mock failure' } }
        : { ok: true, data: command === 'auth account' ? { userId: 'test-account' }
          : command === 'resource upload' ? { resourceId: flag('--resource-id'), mediaType: flag('--type'), sourceProjectId: flag('--project-id') }
          : command === 'node quote' ? { totalMaxCredits: 12, confirmable: true }
          : command === 'canvas create' ? { project: { webUrl: 'https://jimeng.jianying.com/' } } : {} };
      child.stdout.end(JSON.stringify(response)); child.stderr.end(); child.emit('close', 0);
    });
    return child;
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, require: name => name === 'node:child_process' ? { spawn } : require(name), __dirname: directory, process: { env: { JIMENG_OUTPUT_DIR: directory } }, Buffer, setTimeout, clearTimeout });
  const input = { canvasId: randomUUID(), submitId: randomUUID(), updateId: randomUUID(), uploadId: randomUUID(), videoUploadId: randomUUID(), nodeId: 'node_0123456789', accountId: 'test-account', model: 'seedance_2.5_flash', prompt: 'test', duration: 5, aspectRatio: '16:9', resolution: '720p' };
  return { bridge: module.exports, calls, input, directory };
}

test('actual membership bridge uploads typed references, quotes without running and keeps existing modes', async t => {
  for (const [image, video, mode] of [[false, false, 't2v'], [true, false, 'first_last_frame'], [false, true, 'm2v'], [true, true, 'm2v']]) {
    const app = await fixture(t);
    const input = { ...app.input, ...(image ? { image: value('image/png', png) } : {}), ...(video ? { video: value('video/mp4', mp4) } : {}) };
    const result = await app.bridge.call('member_prepare_video', input);
    assert.equal(result.status, 'awaiting_approval');
    const plans = app.calls.filter(args => args.slice(0, 3).join(' ') === 'node create video');
    assert.equal(plans.length, 2); assert.ok(plans[0].includes('--dry-run'));
    for (const args of plans) {
      assert.equal(args[args.indexOf('--mode') + 1], mode);
      assert.equal(args.filter(a => a === '--ref').length, Number(image) + Number(video));
      assert.equal(args.includes('--run'), false);
    }
    const uploads = app.calls.filter(args => args.slice(0, 2).join(' ') === 'resource upload');
    assert.equal(uploads.length, Number(image) + Number(video));
    for (const args of uploads) {
      const kind = args[args.indexOf('--type') + 1];
      const id = input[kind === 'image' ? 'uploadId' : 'videoUploadId'];
      assert.equal(args[args.indexOf('--resource-id') + 1], id);
      assert.equal(args[args.indexOf('--project-id') + 1], input.canvasId);
      assert.deepEqual(await readFile(args[args.indexOf('--file') + 1]), kind === 'image' ? png : mp4);
      assert.ok(plans[1].includes(`res:${id}`));
      assert.ok(plans[1].includes(`${id}@${input.canvasId}`));
    }
    assert.equal(app.calls.some(args => args[0] === 'node' && ['confirm', 'run'].includes(args[1])), false);
    assert.ok(app.bridge.tools.find(tool => tool.name === 'member_prepare_video').inputSchema.properties.video);
  }
});

test('bad media and duplicate identities fail before remote canvas/upload', async t => {
  for (const edit of [
    input => ({ video: value('video/mp4', png) }),
    input => ({ video: value('video/mp4', mp4), videoUploadId: 'invalid' }),
    input => ({ image: value('image/png', png), video: value('video/mp4', mp4), videoUploadId: input.uploadId }),
  ]) {
    const app = await fixture(t);
    await assert.rejects(app.bridge.call('member_prepare_video', { ...app.input, ...edit(app.input) }));
    assert.equal(app.calls.some(args => ['canvas', 'resource', 'node'].includes(args[0])), false);
  }
});

test('upload failure stops preparation without retry, quote or run', async t => {
  const app = await fixture(t, 'resource upload');
  await assert.rejects(app.bridge.call('member_prepare_video', { ...app.input, video: value('video/mp4', mp4) }), /mock failure/);
  assert.equal(app.calls.filter(args => args[0] === 'resource').length, 1);
  assert.equal(app.calls.some(args => args[0] === 'node' && ['quote', 'run', 'confirm'].includes(args[1])), false);
});
