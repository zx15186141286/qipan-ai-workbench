import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'background-ui-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yRz8AAAAASUVORK5CYII=', 'base64');
let release; const gate = new Promise(resolve => { release = resolve; });
let calls = 0;
const provider = http.createServer(async (req, res) => {
  for await (const chunk of req) { /* Wait after the request is received to simulate slow generation. */ }
  calls++; await gate;
  res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result: png.toString('base64') }));
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const server = await createServer({ workspace });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  const boot = await (await fetch(base + '/api/bootstrap')).json();
  const request = async (route, method, body) => {
    const response = await fetch(base + route, { method, headers: { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok); return response.json();
  };
  await request('/api/config', 'PUT', { profiles: ['image', 'music'].map(capability => ({ id: capability, capability, protocol: 'media-json', endpoint: `http://127.0.0.1:${provider.address().port}/generate`, resultType: 'base64', resultPath: 'result' })) });
  const project = await request('/api/projects', 'POST', { title: '后台生成测试', duration: 5, shotCount: 1 });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const go = view => page.locator(`[data-action="view"][data-view="${view}"]`).first().click();
  await page.goto(base); await page.locator('.dashboard').waitFor();
  await go('image');
  await page.locator('[data-action="dashboard-generate"][data-reference]').click();
  await page.locator('#visual-generation-form [name="title"]').fill('雨夜女主 · 近景 · 第一版');
  await page.locator('#visual-generation-form [name="prompt"]').fill('夜景人像');
  await page.locator('#submit-visual').click();
  await page.locator('#modal').waitFor({ state: 'hidden', timeout: 2500 });
  assert.equal(await page.locator('#app').evaluate(el => el.inert), false);
  await page.locator('#background-tasks progress:not([value])').waitFor();
  assert.match(await page.locator('#background-tasks').innerText(), /雨夜女主/);
  await page.locator('#creation-prompt').fill('生成等待期间的新创意');
  await page.waitForFunction(() => document.querySelector('#background-tasks')?.textContent.includes('已用时 2 秒'), { timeout: 10000 });
  assert.equal(await page.locator('#creation-prompt').inputValue(), '生成等待期间的新创意');
  await go('home'); await go('image');
  await page.reload(); await page.locator('#background-tasks progress:not([value])').waitFor();
  assert.equal(calls, 1);
  await go('image');
  await page.locator('#creation-prompt').fill('结果返回也不要覆盖这段未保存内容');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.screenshot({ path: path.join(output, `background-progress-${width}.png`), fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  release();
  await page.locator('#background-tasks progress[value="1"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#creation-prompt').inputValue(), '结果返回也不要覆盖这段未保存内容');
  await go('jobs');
  assert.match(await page.locator('.job-row').innerText(), /雨夜女主 · 近景 · 第一版/);
  await page.locator('[data-action="pipeline-import-job"]').click();
  await page.waitForFunction(() => document.querySelector('.job-row')?.textContent.includes('已导入'));
  await go('assets');
  assert.equal(await page.locator('.asset-info strong').first().textContent(), '雨夜女主 · 近景 · 第一版');
  await page.screenshot({ path: path.join(output, 'background-named-asset.png'), fullPage: true });
  const persisted = await (await fetch(base + `/api/projects/${project.id}`)).json();
  assert.equal(persisted.assets[0].title, '雨夜女主 · 近景 · 第一版');
  assert.equal(persisted.creationDrafts.image, '结果返回也不要覆盖这段未保存内容');
  await page.locator('[data-action="asset-tab"][data-kind="audio"]').click();
  await page.locator('[data-action="pipeline-generate"][data-capability="music"]').click();
  assert.ok(await page.locator('#media-generation-form [name="title"]').inputValue());
  assert.deepEqual(errors, []);
  console.log('PASS: delayed generation accepts immediately; editing, reload, progress, completion notification, named asset and audio title; desktop/mobile layouts. No paid requests.');
} finally {
  release(); await browser?.close(); server.closeAllConnections(); provider.closeAllConnections();
  await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => provider.close(resolve))]);
  await rm(workspace, { recursive: true, force: true });
}
