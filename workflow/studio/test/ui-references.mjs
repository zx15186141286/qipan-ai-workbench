import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'reference-ui-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const calls = [];
const mock = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  calls.push(JSON.parse(Buffer.concat(chunks)));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ result: Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 0, 0, 0, 1]).toString('base64') }));
});
const server = await createServer({ workspace });
await new Promise(r => mock.listen(0, '127.0.0.1', r));
await new Promise(r => server.listen(0, '127.0.0.1', r));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (url, body, method = 'POST') => {
    const response = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text()); return response.json();
  };
  const profile = { id: 'video', name: 'Reference video mock', capability: 'video', model: 'test', protocol: 'media-json', endpoint: `http://127.0.0.1:${mock.address().port}`, requestTemplate: { prompt: '{{prompt}}', image: '{{image}}', video: '{{videoBase64}}' }, resultType: 'base64', resultPath: 'result' };
  await request('/api/config', { profiles: [profile, { ...profile, id: 'no-video', name: 'Image only', requestTemplate: { prompt: '{{prompt}}', image: '{{image}}' } }] }, 'PUT');
  const project = await request('/api/projects', { title: 'Reference project', brief: { duration: 5, shotCount: 1 } });
  const other = await request('/api/projects', { title: 'Other project' });
  await fetch(base + `/api/projects/${other.id}/assets?kind=image&name=other-project.png`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: png });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(base); await page.locator('.dashboard').waitFor();
  await page.locator('#creation-project').selectOption(project.id);
  await page.waitForFunction(() => document.querySelector('.page-head .subline')?.textContent.includes('Reference project'));
  await page.locator('.workspace-nav [data-view="video"]').click();
  await page.locator('[data-reference-video]').click();
  await page.locator('[data-reference-kind="video"]').waitFor();
  const area = kind => page.locator(`[data-reference-kind="${kind}"]`);
  await area('image').locator('[data-reference-library]').click();
  assert.equal(await area('image').locator('[data-reference-id]').count(), 0);
  await area('image').locator('[data-reference-library]').click();
  await page.locator('#visual-reference-file').setInputFiles({ name: 'image-reference.png', mimeType: 'image/png', buffer: png });
  await page.locator('#visual-reference-preview img').waitFor();
  const imageId = await page.locator('[name="referenceAssetId"]').inputValue();
  const video = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const stream = canvas.captureStream(10); const chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    recorder.ondataavailable = e => chunks.push(e.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(); canvas.getContext('2d').fillRect(0, 0, 64, 64);
    for (let i = 0; i < 6; i++) {
      canvas.getContext('2d').fillStyle = i % 2 ? 'red' : 'blue';
      canvas.getContext('2d').fillRect(0, 0, 64, 64);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    recorder.stop(); await done;
    stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  }));
  await page.locator('#visual-source-video').setInputFiles({ name: 'motion-reference.webm', mimeType: 'video/webm', buffer: video });
  await page.locator('#visual-video-preview video').waitFor();
  await page.locator('#visual-video-preview video').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('#visual-video-preview video')?.readyState >= 1);
  const videoId = await page.locator('[name="sourceVideoAssetId"]').inputValue();
  await page.locator('[name="prompt"]').fill('Keep the character and follow the reference movement');
  await page.locator('#visual-generation-form [name="profileId"]').selectOption('no-video');
  assert.equal(await page.locator('#submit-visual').isDisabled(), true);
  assert.match(await page.locator('#reference-compatibility').textContent(), /参考视频/);
  await page.locator('#visual-generation-form [name="profileId"]').selectOption('video');
  for (const kind of ['image', 'video']) {
    await area(kind).locator('[data-reference-clear]').click();
    await area(kind).locator('[data-reference-library]').click();
    await area(kind).locator('input[type="search"]').fill('not-found');
    assert.equal(await area(kind).locator('[data-reference-id]').count(), 0);
    await area(kind).locator('input[type="search"]').fill('reference');
    await area(kind).locator('[data-reference-id]').click();
  }
  assert.equal(await page.locator('[name="referenceAssetId"]').inputValue(), imageId);
  assert.equal(await page.locator('[name="sourceVideoAssetId"]').inputValue(), videoId);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await area('video').scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator('.modal-body').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await page.screenshot({ path: path.join(output, `reference-picker-${width}.png`) });
  }
  await page.locator('#submit-visual').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#background-tasks')?.textContent.includes('完成') || document.querySelector('#toast')?.textContent.includes('后台'));
  for (let i = 0; !calls.length && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].image, `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(calls[0].video, video.toString('base64'));
  const jobs = await (await fetch(base + `/api/projects/${project.id}/jobs`)).json();
  assert.equal(jobs.jobs[0].sourceVideoAssetId, videoId);
  assert.equal(jobs.jobs[0].referenceAssetId, imageId);
  const invalid = await fetch(base + `/api/projects/${other.id}/jobs`, { method: 'POST', headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ capability: 'video', profileId: 'video', sourceVideoAssetId: videoId, prompt: 'test', operationId: 'cross-project' }) });
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 1);
  assert.deepEqual(errors, []);
  console.log('PASS: local image/video uploads, playable video preview, library search/select/remove, project isolation, provider guard, exact reference bytes, responsive layouts. Mock requests only.');
} finally {
  await browser?.close(); server.closeAllConnections(); mock.closeAllConnections();
  await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]);
  await rm(workspace, { recursive: true, force: true });
}
