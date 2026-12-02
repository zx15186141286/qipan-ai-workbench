import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'captions-ui-'));
const output = path.resolve('workflow/studio/test-results'); await mkdir(output, { recursive: true });
let voiceCalls = 0, sttCalls = 0, release;
const gate = new Promise(r => { release = r; });
const mock = http.createServer(async (req, res) => {
  for await (const chunk of req) { }
  if (req.url === '/voice') { voiceCalls++; res.setHeader('Content-Type', 'audio/wav'); res.end('RIFF0000WAVEtest-audio'); }
  else { sttCalls++; await gate; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ words: [{ text: '配音字幕', start: .3, end: 2 }] })); }
});
const server = await createServer({ workspace });
await new Promise(r => mock.listen(0, '127.0.0.1', r));
await new Promise(r => server.listen(0, '127.0.0.1', r));
let browser;
try {
  const base = `http://127.0.0.1:${server.address().port}`, endpoint = `http://127.0.0.1:${mock.address().port}`;
  const { token } = await (await fetch(base + '/api/bootstrap')).json();
  const api = async (url, method = 'GET', body) => {
    const response = await fetch(base + url, { method, headers: { 'X-Workflow-Token': token, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json(); assert.ok(response.ok, JSON.stringify(result)); return result;
  };
  const profiles = [
    { id: 'voice', name: '本地模拟配音', capability: 'voice', protocol: 'media-binary', endpoint: endpoint + '/voice', model: 'voice-model', requestTemplate: { prompt: '{{prompt}}' } },
    { id: 'stt', name: '本地模拟转写', capability: 'transcription', protocol: 'transcription-json', endpoint: endpoint + '/stt', model: 'stt-model', requestTemplate: { audio: '{{audio}}' }, resultPath: 'words' },
  ];
  await api('/api/config', 'PUT', { profiles });
  const p = await api('/api/projects', 'POST', { title: '自动字幕验证', duration: 5, shotCount: 1 });
  const route = `/api/projects/${p.id}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const go = view => page.locator(`.workspace-nav [data-view="${view}"]`).click();
  const voice = () => page.locator('[data-action="pipeline-generate"][data-capability="voice"]').click();
  await page.goto(base); await page.locator(`[data-action="open-project"][data-id="${p.id}"]`).first().click();
  await go('assets'); await page.locator('[data-action="asset-tab"][data-kind="audio"]').click();
  await voice();
  assert.equal(await page.locator('[name="autoTranscribe"]').isChecked(), false);
  assert.equal(await page.locator('[name="transcriptionProfileId"]').isDisabled(), true);
  await page.locator('[name="autoTranscribe"]').check();
  assert.equal(await page.locator('[name="transcriptionProfileId"]').isDisabled(), false);
  await page.locator('[name="prompt"]').fill('配音字幕');
  await page.screenshot({ path: path.join(output, 'captions-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, 'captions-mobile.png') });
  await page.locator('#submit-media').click(); await page.locator('#modal').waitFor({ state: 'hidden' });
  await page.locator('.steps [data-view="shots"]').click();
  await page.locator('[data-shot="scene"]').first().fill('后台生成期间编辑的镜头');
  release();
  for (let i = 0; i < 150; i++) {
    if ((await api(route + '/jobs')).jobs.some(j => j.captionChain?.status === 'done')) break;
    await delay(100);
  }
  const completed = await api(route);
  assert.equal(completed.shots[0].captions[0].startMs, 300);
  assert.equal(await page.locator('[data-shot="scene"]').first().inputValue(), '后台生成期间编辑的镜头');
  await page.locator('[data-action="save-project"]').first().click();
  for (let i = 0; i < 50; i++) {
    if ((await api(route)).shots[0].scene === '后台生成期间编辑的镜头') break;
    await delay(100);
  }
  const saved = await api(route); assert.equal(saved.shots[0].scene, '后台生成期间编辑的镜头'); assert.equal(saved.shots[0].captions[0].startMs, 300); assert.equal(saved.assets.length, 1);
  await go('jobs'); await page.getByText('字幕已回填', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'captions-complete-mobile.png') });
  assert.equal(voiceCalls, 1); assert.equal(sttCalls, 1);
  await api('/api/config', 'PUT', { profiles: profiles.slice(0, 1) });
  await page.reload(); await page.locator('.dashboard').waitFor(); await go('assets');
  await page.locator('[data-action="asset-tab"][data-kind="audio"]').click(); await voice();
  assert.equal(await page.locator('[name="autoTranscribe"]').isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log('PASS: opt-in, provider choice, automatic captions, concurrent editing merge, disabled missing provider, desktop/mobile');
} catch (error) { console.error(error); throw error; }
finally {
  release(); await browser?.close(); server.closeAllConnections(); mock.closeAllConnections();
  await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]);
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
