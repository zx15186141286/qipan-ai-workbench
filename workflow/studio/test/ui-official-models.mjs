import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'official-models-ui-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
let queries = 0;
const server = await createServer({ workspace, officialModelQuery: async () => {
  queries++;
  return { TotalCount: 3, Items: [
    { Id: 'ep-ready', Name: '画面制作', Status: 'Running', ModelReference: { FoundationModel: { Name: '测试图像模型', ModelVersion: 'v2' } } },
    { Id: 'ep-stopped', Name: '已停用模型', Status: 'Stopped' },
    { Id: 'ep-unknown', Name: '未知状态模型', Status: 'Creating' }
  ] };
} });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  const boot = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json' };
  const request = (url, method, body) => fetch(base + url, { method, headers, body: JSON.stringify(body) });
  const p = { id: 'ark', name: '方舟图片', capability: 'image', protocol: 'media-json', endpoint: base + '/mock-provider', model: 'manual-model', modelCatalog: 'volcengine', requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' } };
  assert.ok((await request('/api/config', 'PUT', { profiles: [p] })).ok);
  const project = await (await request('/api/projects', 'POST', { title: '模型测试', duration: 3, shotCount: 1 })).json();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; const submissions = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (req.method() === 'POST' && /\/(jobs|generate)$/.test(new URL(req.url()).pathname)) submissions.push(req.url()); });
  const go = view => page.locator(`.workspace-nav [data-view="${view}"]`).click();
  await page.goto(base); await page.locator('.dashboard').waitFor();
  await go('settings');
  await page.locator('.official-settings summary').click();
  await page.locator('#ark-ak').fill('ui-test-ak');
  await page.locator('#ark-sk').fill('ui-test-sk');
  await page.locator('[data-official-sync]').click();
  await page.waitForFunction(() => document.querySelector('#official-model-status').textContent.includes('已同步 3'));
  assert.equal(queries, 1);
  assert.equal(await page.locator('#ark-sk').inputValue(), '');
  const publicState = await (await fetch(base + '/api/bootstrap')).text();
  assert.ok(!publicState.includes('ui-test-ak') && !publicState.includes('ui-test-sk'));
  await page.screenshot({ path: path.join(output, 'official-model-settings.png'), fullPage: true });
  await go('image');
  const menu = page.locator('#creation-model-picker-menu');
  await page.locator('#creation-model-picker-model').click();
  assert.equal(await menu.locator('[data-model-id="ep-stopped"]').isDisabled(), true);
  assert.equal(await menu.locator('[data-model-id="ep-unknown"]').isDisabled(), true);
  await menu.getByRole('searchbox').fill('v2');
  assert.equal(await menu.locator('[data-model-id]').count(), 1);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.equal(await page.locator('#creation-model-picker-model span').textContent(), '测试图像模型');
  await page.locator('[data-action="dashboard-generate"][data-reference]').click();
  await page.locator('#visual-provider-model').click();
  await page.locator('#visual-provider-menu').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#visual-provider-menu [data-model-id="ep-ready"]').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modal').isVisible(), true);
  await page.locator('#modal [data-action="close-modal"]').first().click();
  await go('home'); await page.reload(); await page.locator('.dashboard').waitFor(); await go('image');
  assert.equal(await page.locator('#creation-model-picker-model span').textContent(), '测试图像模型');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.locator('#creation-model-picker-model').click();
    await menu.waitFor({ state: 'visible' });
    await menu.getByRole('searchbox').fill('no-such-model');
    assert.equal(await menu.locator('.model-empty').textContent(), '没有匹配的模型');
    await menu.getByRole('searchbox').fill('');
    const bounds = await menu.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y >= 0);
    assert.ok(bounds.y + bounds.height <= (width === 390 ? 844 : 1000));
    await page.screenshot({ path: path.join(output, `official-model-menu-${width}.png`), fullPage: true });
    await page.keyboard.press('Escape');
  }
  const denied = await request(`/api/projects/${project.id}/jobs`, 'POST', { operationId: 'blocked-endpoint', profileId: 'ark', model: 'ep-stopped', capability: 'image', prompt: 'test' });
  assert.equal(denied.status, 400); assert.match((await denied.json()).error, /尚未就绪/);
  await go('settings'); await page.locator('.official-settings summary').click();
  await page.locator('[data-official-clear]').click();
  await page.waitForFunction(() => document.querySelector('#official-model-status').textContent.includes('已清除'));
  assert.equal((await (await fetch(base + '/api/official-models')).json()).models.length, 0);
  assert.deepEqual(errors, []); assert.deepEqual(submissions, []);
  console.log('PASS: official settings, credential redaction, sync, searchable model picker, keyboard controls, disabled states, project persistence, dialog and mobile positioning. Only mocked discovery; no paid generation.');
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
