import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from '../server.mjs';
import { validateMemberInput } from '../lib/jimeng-member.mjs';

async function fixture(t) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'jimeng-member-'));
  const script = path.join(workspace, 'member-mcp.cjs');
  await copyFile(new URL('./fixtures/member-mcp.cjs', import.meta.url), script);
  let server;
  let base; let token;
  const start = async () => {
    server = await createServer({ workspace });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    token = (await (await fetch(base + '/api/bootstrap')).json()).token;
  };
  const stop = async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
  await start();
  t.after(async () => { await stop(); await rm(workspace, { recursive: true, force: true }); });
  const request = async (route, method = 'GET', body) => {
    const res = await fetch(base + route, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const profile = { id: 'member', protocol: 'jimeng-member', capability: 'video', mcpScript: script, model: 'seedance_2.5_flash', cliProfile: 'default' };
  assert.equal((await request('/api/config', 'PUT', { profiles: [profile] })).status, 200);
  const project = (await request('/api/projects', 'POST', { title: '会员测试', duration: 5, shotCount: 1 })).body;
  const trace = async () => (await readFile(path.join(workspace, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const upload = async (id, kind, bytes) => {
    const res = await fetch(`${base}/api/projects/${id}/assets?kind=${kind}`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: bytes });
    assert.equal(res.status, 201); return (await res.json()).assets.at(-1);
  };
  return { workspace, request, profile, project, upload, route: `/api/projects/${project.id}`, trace, restart: async () => { await stop(); await start(); } };
}

test('member quotes enter the ledger and budget guards the approved credit ceiling', async t => {
  const app = await fixture(t);
  await app.request('/api/config', 'PUT', { profiles: [{ ...app.profile, pricing: { source: 'mcp' } }] });
  app.project.workflow.budget = 10; app.project.workflow.currency = 'CREDIT';
  await app.request(app.route, 'PUT', app.project);
  const { body: { job } } = await app.request(app.route + '/jobs', 'POST', { operationId: 'quote', capability: 'video', prompt: 'test', duration: 5 });
  assert.equal(job.status, 'awaiting_approval'); assert.equal(job.cost.estimate.amount, 12);
  const approval = app.route + '/jobs/' + job.id + '/approve';
  assert.equal((await app.request(approval, 'POST', { creditCeiling: 12 })).status, 409);
  assert.equal((await app.trace()).filter(c => c.name === 'member_submit_video').length, 0);
  const latest = (await app.request(app.route)).body;
  latest.workflow.budget = 15; assert.equal((await app.request(app.route, 'PUT', latest)).status, 200);
  assert.equal((await app.request(approval, 'POST', { creditCeiling: 16 })).status, 409);
  assert.equal((await app.request(approval, 'POST', { creditCeiling: 14 })).status, 200);
  assert.equal((await app.request(app.route + '/costs')).body.committed, 14);
  assert.equal((await app.trace()).filter(c => c.name === 'member_submit_video').length, 1);
});

test('video and mixed references preserve bytes and independent upload IDs without approving generation', async t => {
  const app = await fixture(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const mp4 = Buffer.alloc(32); mp4.write('ftyp', 4);
  const image = await app.upload(app.project.id, 'image', png);
  const video = await app.upload(app.project.id, 'video', mp4);
  for (const mixed of [false, true]) {
    const input = { operationId: mixed ? 'mixed' : 'video-only', capability: 'video', prompt: '参考视频的运动', sourceVideoAssetId: video.id, ...(mixed ? { referenceAssetId: image.id } : {}) };
    const response = await app.request(app.route + '/jobs', 'POST', input);
    assert.equal(response.status, 201);
    const job = response.body.job;
    assert.equal(job.status, 'awaiting_approval');
    const saved = JSON.parse(await readFile(path.join(app.workspace, 'projects', app.project.id, 'generation-jobs.json'), 'utf8')).find(j => j.id === job.id);
    assert.ok(saved.member.videoUploadId);
    assert.notEqual(saved.member.videoUploadId, saved.member.uploadId);
    const prepared = (await app.trace()).filter(c => c.name === 'member_prepare_video').at(-1).args;
    assert.equal(prepared.video, `data:video/mp4;base64,${mp4.toString('base64')}`);
    assert.equal(prepared.image, mixed ? `data:image/png;base64,${png.toString('base64')}` : '');
    assert.equal(prepared.videoUploadId, saved.member.videoUploadId);
    assert.equal(prepared.videoBase64, undefined);
    await app.restart();
    assert.equal((await app.request(app.route + '/jobs', 'POST', input)).body.job.id, job.id);
  }
  assert.equal((await app.trace()).filter(c => c.name === 'member_submit_video').length, 0);
  assert.equal((await app.trace()).filter(c => c.name === 'member_prepare_video').length, 2);
  const rejected = await app.request(app.route + '/jobs', 'POST', { operationId: 'unsupported-video', capability: 'video', model: 'image-only', prompt: 'test', sourceVideoAssetId: video.id });
  assert.equal(rejected.status, 400);
  const other = (await app.request('/api/projects', 'POST', { title: '另一个项目' })).body;
  assert.equal((await app.request(`/api/projects/${other.id}/jobs`, 'POST', { operationId: 'foreign-video', capability: 'video', prompt: 'test', sourceVideoAssetId: video.id })).status, 400);
  assert.equal((await app.trace()).filter(c => c.name === 'member_prepare_video').length, 2);
  await writeFile(path.join(app.workspace, 'legacy-schema'), 'yes');
  const legacy = (await app.request(app.route + '/jobs', 'POST', { operationId: 'legacy', capability: 'video', prompt: 'test', sourceVideoAssetId: video.id })).body.job;
  assert.equal(legacy.status, 'failed');
  assert.match(legacy.error, /尚未升级/);
  assert.equal((await app.trace()).filter(c => c.name === 'member_prepare_video').length, 2);
});

test('membership reference validation respects type counts, required types and mode-specific duration', () => {
  const model = { model: 'test', modes: [{ name: 'm2v', references: { min: 1, max: 2, types: [{ mediaType: 'image', min: 0, max: 1 }, { mediaType: 'video', min: 1, max: 1 }], requireAnyOfTypes: ['video'] }, flags: [{ flag: '--duration', min: 4, max: 10, step: 1 }] }] };
  const input = { model: 'test', prompt: 'test', video: 'video', duration: 5 };
  assert.equal(validateMemberInput([model], input).video, 'video');
  assert.equal(validateMemberInput([model], { ...input, image: 'image' }).image, 'image');
  assert.throws(() => validateMemberInput([model], { ...input, duration: 3 }), /时长/);
  assert.throws(() => validateMemberInput([{ ...model, modes: [{ ...model.modes[0], references: { ...model.modes[0].references, max: 1 } }] }], { ...input, image: 'image' }), /参考素材组合/);
  assert.throws(() => validateMemberInput([{ ...model, modes: [{ ...model.modes[0], references: { min: 1, max: 2, types: [{ mediaType: 'image', min: 0, max: 2 }] } }] }], input), /参考素材组合/);
});

test('membership quote is separate from approval, preserves task IDs across restart and isolates project adoption', async t => {
  const app = await fixture(t);
  const sync = await app.request('/api/jimeng-member/member/sync', 'POST', {});
  assert.equal(sync.status, 200); assert.equal(sync.body.models[0].name, '即梦 Seedance 2.5 Flash');
  const input = { operationId: 'one', capability: 'video', prompt: 'video', shotId: app.project.shots[0].id };
  let job = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
  assert.equal(job.status, 'awaiting_approval'); assert.equal(job.member.credits, 12);
  assert.match(job.member.nodeId, /^node_[0-9a-hjkmnp-tv-z]{10}$/);
  assert.equal((await app.trace()).filter(c => c.name === 'member_submit_video').length, 0);
  const duplicate = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
  assert.equal(duplicate.id, job.id);
  const route = `${app.route}/jobs/${job.id}`;
  assert.equal((await app.request(route + '/approve', 'POST', { creditCeiling: 11 })).status, 400);
  const other = (await app.request('/api/projects', 'POST', { title: '隔离项目', duration: 5, shotCount: 1 })).body;
  assert.equal((await app.request(`/api/projects/${other.id}/jobs/${job.id}/approve`, 'POST', { creditCeiling: 12 })).status, 404);
  job = (await app.request(route + '/approve', 'POST', { creditCeiling: 12 })).body.job;
  assert.equal(job.status, 'pending'); assert.equal(job.providerJobId, job.member.submitId);
  assert.equal((await app.request(route + '/approve', 'POST', { creditCeiling: 12 })).status, 409);
  await app.restart();
  job = (await app.request(route + '/poll', 'POST', {})).body.job;
  assert.equal(job.status, 'ready');
  const adopted = (await app.request(route + '/import', 'POST', {})).body;
  assert.equal(adopted.project.assets[0].kind, 'video');
  assert.equal((await app.request(`/api/projects/${other.id}`)).body.assets.length, 0);
  assert.equal((await app.trace()).filter(c => c.name === 'member_submit_video').length, 1);
});

test('uncertain membership submission only queries original ID and never repeats generation', async t => {
  const app = await fixture(t);
  await writeFile(path.join(app.workspace, 'lose-submit-response'), 'yes');
  const input = { operationId: 'lost', capability: 'video', prompt: 'video' };
  let job = (await app.request(app.route + '/jobs', 'POST', input)).body.job;
  const route = `${app.route}/jobs/${job.id}`;
  job = (await app.request(route + '/approve', 'POST', { creditCeiling: 12 })).body.job;
  assert.equal(job.status, 'uncertain'); assert.ok(job.providerJobId);
  await app.request(app.route + '/jobs', 'POST', input);
  assert.equal((await app.request(route + '/approve', 'POST', { creditCeiling: 12 })).status, 409);
  assert.equal((await app.request(route + '/poll', 'POST', {})).body.job.status, 'ready');
  const calls = await app.trace();
  assert.equal(calls.filter(c => c.name === 'member_submit_video').length, 1);
  assert.equal(calls.find(c => c.name === 'member_video_status').args.submitId, job.providerJobId);
});

test('unsupported duration rejected before canvas creation and changed CLI profile blocks old tasks', async t => {
  const app = await fixture(t);
  const project = (await app.request('/api/projects', 'POST', { title: '三秒', duration: 3, shotCount: 1 })).body;
  assert.equal((await app.request(`/api/projects/${project.id}/jobs`, 'POST', { operationId: 'short', capability: 'video', prompt: 'test' })).status, 400);
  assert.equal((await app.trace()).filter(c => c.name === 'member_prepare_video').length, 0);
  let job = (await app.request(app.route + '/jobs', 'POST', { operationId: 'five', capability: 'video', prompt: 'test' })).body.job;
  const route = `${app.route}/jobs/${job.id}`;
  job = (await app.request(route + '/approve', 'POST', { creditCeiling: 12 })).body.job;
  await app.request('/api/config', 'PUT', { profiles: [{ ...app.profile, cliProfile: 'other' }] });
  const polled = (await app.request(route + '/poll', 'POST', {})).body.job;
  assert.match(polled.error, /older API configuration/);
  assert.equal((await app.trace()).filter(c => c.name === 'member_video_status').length, 0);
});
