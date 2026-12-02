import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'local-upload-ui-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
const server = await createServer({ workspace });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const click = action => page.locator(`[data-action="${action}"]`).first().click();
  const assets = () => page.locator('.workspace-nav [data-view="assets"]').click();
  const upload = () => page.locator('button[form="asset-form"]').click();
  await page.goto(base);
  await page.locator('.dashboard').waitFor();
  await click('new-project');
  await page.locator('#new-project-form [name="title"]').fill('Local upload verification');
  await page.locator('button[form="new-project-form"]').click();
  await page.locator('.steps').waitFor();
  await assets();
  const bootstrap = await (await fetch(base + '/api/bootstrap')).json();
  const id = bootstrap.projects[0].id;
  const project = async () => (await fetch(`${base}/api/projects/${id}`)).json();
  const shotId = (await project()).shots[0].id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const wav = Buffer.alloc(46);
  wav.write('RIFF'); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2, 40);
  const files = [
    { name: 'portrait.PNG', mimeType: 'image/png', buffer: png },
    { name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 0, 0, 0, 1]) },
    { name: 'music.wav', mimeType: '', buffer: wav },
  ];
  await click('import-asset');
  assert.equal(await page.locator('#asset-form [name="kind"]').inputValue(), 'auto');
  await page.locator('#asset-files').setInputFiles(files);
  await click('close-modal');
  assert.equal((await project()).assets.length, 0);

  await click('import-asset');
  await page.locator('#asset-form [name="shotId"]').selectOption(shotId);
  await page.locator('#asset-files').setInputFiles(files);
  await page.screenshot({ path: path.join(output, 'local-upload-desktop.png') });
  await upload();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  let saved = await project();
  assert.deepEqual(saved.assets.map(a => a.kind), ['image', 'video', 'audio']);
  for (const [index, asset] of saved.assets.entries()) {
    assert.equal(asset.shotId, shotId);
    assert.equal(asset.name, files[index].name);
    const bytes = Buffer.from(await (await fetch(base + asset.url)).arrayBuffer());
    assert.deepEqual(bytes, files[index].buffer);
  }
  await page.reload();
  await page.locator('.dashboard').waitFor();
  await assets();
  assert.equal(await page.locator('.asset-item').count(), 1);
  await click('workbench-rename-asset');
  const renameInput = page.locator('#rename-asset-form [name="name"]');
  const renameSubmit = page.locator('button[form="rename-asset-form"]');
  assert.equal(await renameInput.inputValue(), 'portrait.PNG');
  await renameInput.fill('Canceled rename'); await click('close-modal');
  assert.equal((await project()).assets[0].name, 'portrait.PNG');
  await click('workbench-rename-asset');
  await renameInput.fill('   '); await renameSubmit.click();
  await page.locator('#modal-error').filter({ hasText: '请输入素材名称' }).waitFor();
  await renameInput.fill('角色设定.png'); await renameSubmit.click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.asset-info strong').textContent(), '角色设定.png');
  assert.equal(await page.locator('.asset-tools a[download]').getAttribute('download'), '角色设定.png');
  assert.equal((await project()).assets[0].shotId, shotId);
  await page.reload(); await page.locator('.dashboard').waitFor(); await assets();
  assert.equal(await page.locator('.asset-info strong').textContent(), '角色设定.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await click('workbench-rename-asset');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, 'asset-rename-mobile.png') });
  await click('close-modal'); await page.setViewportSize({ width: 1440, height: 1000 });

  await click('import-asset');
  await page.locator('#asset-files').setInputFiles([
    { ...files[0], name: 'second.png' }, { ...files[2], name: 'retry.wav' },
  ]);
  let failOnce = true;
  const posts = [];
  await page.route('**/assets?**', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const name = new URL(route.request().url()).searchParams.get('name');
    posts.push(name);
    if (name === 'retry.wav' && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Upload interrupted' }) });
    }
    return route.continue();
  });
  await upload();
  await page.locator('#modal-error').filter({ hasText: 'Upload interrupted' }).waitFor();
  assert.deepEqual(await page.locator('#asset-files').evaluate(el => [...el.files].map(f => f.name)), ['retry.wav']);
  await upload();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  saved = await project();
  assert.equal(saved.assets.length, 5);
  assert.deepEqual(posts, ['second.png', 'retry.wav', 'retry.wav']);
  assert.ok(saved.assets.slice(3).every(a => a.shotId === ''));
  assert.equal(await page.locator('.asset-item').count(), 2);

  await page.setViewportSize({ width: 390, height: 844 });
  await click('import-asset');
  await page.locator('#asset-files').setInputFiles({ name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
  await upload();
  await page.locator('#modal-error').filter({ hasText: 'unsupported.txt' }).waitFor();
  assert.equal((await project()).assets.length, 5);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, 'local-upload-mobile.png') });
  assert.deepEqual(errors, []);
  console.log('PASS local upload: mixed files, exact bytes, shot association, persistence, cancel, retry, validation and mobile layout');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(workspace, { recursive: true, force: true });
}
