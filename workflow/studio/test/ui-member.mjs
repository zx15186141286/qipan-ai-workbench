import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, copyFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'member-ui-'));
const script = path.join(workspace, 'member-mcp.cjs');
await copyFile(new URL('./fixtures/member-mcp.cjs', import.meta.url), script);
const server = await createServer({ workspace });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
let browser;
try {
  const boot = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method, body = {}) => {
    const response = await fetch(base + route, { method, headers: { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text()); return response.json();
  };
  await request('/api/config', 'PUT', { profiles: [{ id: 'member', name: '即梦官网账号', capability: 'video', protocol: 'jimeng-member', model: 'seedance_2.5_flash', mcpScript: script }] });
  await request('/api/projects', 'POST', { title: '即梦视频制作', duration: 5, shotCount: 1 });
  await request('/api/jimeng-member/member/sync', 'POST');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(base); await page.locator('.dashboard').waitFor();
  await page.locator('.workspace-nav [data-view="video"]').click();
  await page.getByText('测试账号 · 会员 · 可用积分 40', { exact: true }).waitFor();
  await page.locator('#creation-model-picker-model').click();
  await page.getByRole('option').filter({ hasText: '即梦 Seedance 2.5 Flash' }).click();
  assert.match(await page.locator('#creation-model-picker-model').innerText(), /即梦 Seedance/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.screenshot({ path: path.join(output, `member-video-${width}.png`), fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('[data-action="dashboard-generate"][data-reference]').click();
  await page.locator('#visual-generation-form [name="prompt"]').fill('测试视频');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const video = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const stream = canvas.captureStream(10); const chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    recorder.ondataavailable = event => chunks.push(event.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < 6; i++) {
      canvas.getContext('2d').fillStyle = i % 2 ? 'red' : 'blue';
      canvas.getContext('2d').fillRect(0, 0, 64, 64);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    recorder.stop(); await done; stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  }));
  await page.locator('#visual-reference-file').setInputFiles({ name: 'character.png', mimeType: 'image/png', buffer: png });
  await page.locator('#visual-reference-preview img').waitFor();
  await page.locator('#visual-source-video').setInputFiles({ name: 'motion.webm', mimeType: 'video/webm', buffer: video });
  await page.waitForFunction(() => document.querySelector('#visual-video-preview video')?.readyState >= 1);
  await page.locator('[data-reference-kind="video"] [data-reference-clear]').click();
  await page.locator('[data-reference-kind="video"] [data-reference-library]').click();
  await page.locator('[data-reference-kind="video"] [data-reference-id]').click();
  await page.locator('#visual-provider-model').click();
  await page.locator('#visual-provider-menu [data-model-id="image-only"]').click();
  assert.equal(await page.locator('#submit-visual').isDisabled(), true);
  assert.match(await page.locator('#reference-compatibility').innerText(), /参考素材组合/);
  await page.locator('#visual-provider-model').click();
  await page.locator('#visual-provider-menu [data-model-id="seedance_2.5_flash"]').click();
  assert.equal(await page.locator('#submit-visual').isDisabled(), false);
  await page.locator('#visual-provider [data-member-refresh]').click();
  await page.waitForFunction(() => !document.querySelector('#visual-provider [data-member-refresh]').disabled);
  assert.equal(await page.locator('#submit-visual').isDisabled(), false);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.locator('#visual-video-preview').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.modal-body').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await page.screenshot({ path: path.join(output, `member-references-${width}.png`) });
  }
  assert.equal(await page.locator('#submit-visual').innerText(), '准备视频并获取报价');
  await page.locator('#submit-visual').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await page.locator('.workspace-nav [data-view="jobs"]').click();
  await page.locator('[data-action="pipeline-approve-job"]').waitFor();
  assert.match(await page.locator('[data-action="pipeline-approve-job"]').innerText(), /12 积分/);
  const calls = (await readFile(path.join(workspace, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const prepared = calls.find(call => call.name === 'member_prepare_video').args;
  assert.equal(prepared.video, `data:video/webm;base64,${video.toString('base64')}`);
  assert.equal(prepared.image, `data:image/png;base64,${png.toString('base64')}`);
  assert.notEqual(prepared.uploadId, prepared.videoUploadId);
  assert.equal(calls.some(call => call.name === 'member_submit_video'), false);
  await page.locator('[data-action="pipeline-approve-job"]').click();
  await page.getByText(/本次最多消耗 12 积分/).waitFor();
  assert.equal(await page.locator('#confirm-action').innerText(), '确认积分并生成');
  await page.screenshot({ path: path.join(output, 'member-approval.png'), fullPage: true });
  await page.locator('#modal [data-action="close-modal"]').first().click();
  assert.deepEqual(errors, []);
  console.log('Membership UI: image/video upload and library selection, incompatible model guard, refresh, exact reference bytes, quote/approval and 1440/390 layouts passed. No real generation.');
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
