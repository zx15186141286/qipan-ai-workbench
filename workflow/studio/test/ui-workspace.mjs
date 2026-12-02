import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'workspace-navigation-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
const server = await createServer({ workspace });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  const boot = await (await fetch(base + '/api/bootstrap')).json();
  const profiles = ['image', 'video'].map(capability => ({ id: capability, capability, name: capability, model: `${capability}-a`, models: [`${capability}-a`, `${capability}-b`], protocol: 'media-json', endpoint: base + '/mock-provider', requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' } }));
  assert.equal((await fetch(base + '/api/config', { method: 'PUT', headers: { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ profiles }) })).status, 200);
  const post = async (url, body) => {
    const response = await fetch(base + url, { method: 'POST', headers: { 'X-Workflow-Token': boot.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok); return response.json();
  };
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [], paid = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    if (route.request().method() === 'POST' && /\/(generate|jobs|render)(\/|$)/.test(new URL(route.request().url()).pathname)) { paid.push(route.request().url()); await route.abort(); }
    else await route.continue();
  });
  const go = async view => { await page.locator(`.workspace-nav [data-view="${view}"]`).click(); await page.locator(`.workspace-nav [data-view="${view}"].active`).waitFor(); };
  const close = () => page.locator('#modal [data-action="close-modal"]').first().click();
  await page.goto(base); await page.locator('.dashboard').waitFor();
  assert.equal(await page.locator('.workspace-nav-item').count(), 11);
  for (const view of ['image', 'video', 'assets', 'jobs', 'workflow', 'edit', 'monitor', 'skills', 'system']) {
    await go(view); assert.equal(await page.locator('.content').innerText().then(t => t.length > 0), true);
  }
  await go('image'); await page.locator('#creation-prompt').fill('测试创作草稿');
  await page.locator('[data-action="dashboard-generate"]').last().click();
  await page.locator('#new-project-form').waitFor(); await close();
  const first = await post('/api/projects', { title: '城市短片', brief: { duration: 3, shotCount: 1 } });
  const second = await post('/api/projects', { title: '角色设定', brief: { duration: 3, shotCount: 1 } });
  await page.reload(); await page.locator('.dashboard').waitFor();
  assert.deepEqual(await page.locator('.metric strong').allTextContents(), ['2', '0', '0', '2']);
  await page.locator('#creation-prompt').fill('清晨的城市街道，人物走向车站');
  await page.locator('[name="dashboard-kind"][value="video"]').check();
  await page.locator('#creation-project').selectOption(first.id);
  await page.waitForFunction(() => document.querySelector('.page-head .subline')?.textContent.includes('城市短片'));
  assert.equal(await page.locator('#creation-prompt').inputValue(), '');
  assert.equal(await page.locator('[name="dashboard-kind"][value="image"]').isChecked(), true);
  await page.locator('#creation-prompt').fill('清晨的城市街道，人物走向车站');
  await page.locator('[name="dashboard-kind"][value="video"]').check();
  await page.locator('[data-action="dashboard-generate"][data-skill]').click();
  await page.locator('#generation-skill-options').waitFor();
  assert.equal(await page.locator('.modal-head h2').textContent(), '生成视频');
  assert.equal(await page.locator('#visual-generation-form [name="prompt"]').inputValue(), '清晨的城市街道，人物走向车站');
  await close();
  await go('image'); await page.locator('#creation-prompt').fill('水彩风格的角色设定图');
  await page.locator('#creation-model-picker-model').click();
  await page.locator('#creation-model-picker-menu [data-model-id="image-b"]').click();
  await page.locator('[data-action="dashboard-generate"][data-reference]').click();
  await page.locator('#visual-reference-file').waitFor();
  assert.equal(await page.locator('.modal-head h2').textContent(), '生成图片');
  assert.equal(await page.locator('#visual-provider-model span').textContent(), 'image-b');
  assert.equal(await page.locator('#visual-generation-form [name="prompt"]').inputValue(), '水彩风格的角色设定图');
  await close();
  await page.locator('#creation-project').selectOption(second.id);
  await page.waitForFunction(() => document.querySelector('.page-head .subline')?.textContent.includes('角色设定'));
  assert.equal(await page.locator('#creation-prompt').inputValue(), '');
  assert.equal(await page.locator('#creation-model-picker-model span').textContent(), 'image-a');
  await page.locator('#creation-prompt').fill('第二个项目的独立草稿');
  await page.locator('#creation-project').selectOption(first.id);
  await page.waitForFunction(() => document.querySelector('.page-head .subline')?.textContent.includes('城市短片'));
  assert.equal(await page.locator('#creation-prompt').inputValue(), '水彩风格的角色设定图');
  await page.reload(); await page.locator('.dashboard').waitFor();
  assert.ok((await page.locator('.page-head .subline').textContent()).includes('城市短片'));
  await go('image');
  assert.equal(await page.locator('#creation-prompt').inputValue(), '水彩风格的角色设定图');
  assert.equal(await page.locator('#creation-model-picker-model span').textContent(), 'image-b');
  await page.locator('#creation-project').selectOption(second.id);
  await page.waitForFunction(() => document.querySelector('.page-head .subline')?.textContent.includes('角色设定'));
  assert.equal(await page.locator('#creation-prompt').inputValue(), '第二个项目的独立草稿');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const view of ['home', 'image', 'video', 'jobs', 'monitor', 'system']) {
      await go(view);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${view} ${width}: overflow`);
      await page.screenshot({ path: path.join(output, `workspace-${view}-${width}.png`), fullPage: true });
    }
  }
  assert.deepEqual(errors, []); assert.deepEqual(paid, []);
  console.log('PASS: 11 navigation sections, empty projects, real counters, composer draft persistence, project switching, image/video modal shortcuts, inline Skill picker, desktop/mobile layouts. No paid requests.');
} finally {
  await browser?.close(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
