import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(os.tmpdir(), 'kling-browser-'));
const server = await createServer({ workspace });
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const { token } = await (await fetch(base + '/api/bootstrap')).json();
const write = async (url, method, body) => {
  const response = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(response.ok, await response.clone().text()); return response.json();
};
const project = await write('/api/projects', 'POST', { title: 'Model selection test', duration: 5, shotCount: 1 });
await write('/api/config', 'PUT', { profiles: [{ id: 'kling', name: '可灵官方 API · 视频', capability: 'video', protocol: 'kling-api' }] });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('.workspace-nav [data-view="video"]').click();
  await page.locator('#creation-model-picker-model').click();
  assert.equal(await page.locator('#creation-model-picker-menu [data-model-id]').count(), 4);
  await page.getByRole('option', { name: /Kling 4.0 Flash/ }).click();
  assert.equal(await page.locator('#creation-model-picker [name="model"]').inputValue(), 'kling-4.0-flash');
  await page.locator('.workspace-nav [data-view="settings"]').click();
  await page.locator('[data-action="pipeline-tab"][data-capability="video"]').click();
  const profile = page.locator('.profile').filter({ hasText: '可灵官方 API' });
  assert.equal(await profile.locator('[data-profile="model"] option').count(), 4);
  assert.equal(await profile.locator('[data-profile="modelCatalog"]').count(), 0);
  await profile.locator('[data-action="pipeline-mcp-check"]').click();
  await page.getByText('请在 API 配置中保存可灵 API Key。', { exact: true }).first().waitFor();
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.workspace-nav [data-view="video"]').click();
  await page.waitForFunction(() => document.querySelector('#creation-model-picker [name="model"]')?.value === 'kling-4.0-flash');
  assert.equal(await page.locator('#creation-model-picker [name="model"]').inputValue(), 'kling-4.0-flash');
  const saved = await (await fetch(`${base}/api/projects/${project.id}`)).json();
  assert.equal(saved.creationDrafts.selections.video.model, 'kling-4.0-flash');
  const out = path.resolve('output/kling-verification'); await mkdir(out, { recursive: true });
  for (const [name, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.locator('#creation-model-picker-model').click();
    const menu = page.locator('#creation-model-picker-menu');
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
    assert.ok(box.y >= 0 && box.y + box.height <= height + 1);
    await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
    await page.getByRole('option', { name: /Kling 3.0 Turbo/ }).click();
    assert.equal(await page.locator('#creation-model-picker [name="model"]').inputValue(), 'kling-3.0-turbo');
  }
  assert.deepEqual(errors, []);
  console.log('PASS: four models, selection persistence, API Key configuration, missing-key message, desktop/mobile bounds, no page errors');
} finally {
  await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
