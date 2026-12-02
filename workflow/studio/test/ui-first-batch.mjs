import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const workspace = await mkdtemp(path.join(tmpdir(), 'first-batch-ui-'));
const output = path.resolve('workflow/studio/test-results');
await mkdir(output, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
let submits = 0, queryFailure = true;
const mock = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/generate') { submits++; res.end(JSON.stringify({ id: 'saved-provider-task', status: 'pending' })); }
  else if (queryFailure) { res.statusCode = 503; res.end('{}'); }
  else res.end(JSON.stringify({ status: 'done', result: png.toString('base64') }));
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
  let p = await api('/api/projects', 'POST', { title: '成片采用与任务恢复验证', duration: 5, shotCount: 1 });
  const projectRoute = `/api/projects/${p.id}`;
  const upload = async name => {
    const res = await fetch(`${base}${projectRoute}/assets?${new URLSearchParams({ name, kind: 'image', shotId: p.shots[0].id })}`, { method: 'POST', headers: { 'X-Workflow-Token': token }, body: png });
    assert.equal(res.status, 201); p = await res.json(); return p.assets.at(-1).id;
  };
  const first = await upload('角色定稿.png'); await upload('备选版本.png');
  p.shots[0].captions = [{ text: '原配音字幕', startMs: 200, endMs: 1000 }];
  p = await api(projectRoute, 'PUT', p);
  await api('/api/config', 'PUT', { profiles: [{ id: 'async', name: '测试服务', capability: 'image', protocol: 'media-json', endpoint: endpoint + '/generate', async: true, jobIdPath: 'id', statusPath: 'status', successValues: ['done'], failureValues: ['failed'], pollEndpoint: endpoint + '/query/{{jobId}}', resultType: 'base64', resultPath: 'result' }] });
  const { job } = await api(projectRoute + '/jobs', 'POST', { capability: 'image', profileId: 'async', prompt: 'test', operationId: 'one-submit', title: '可恢复任务' });
  await api(`${projectRoute}/jobs/${job.id}/poll`, 'POST', {});
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const click = action => page.locator(`[data-action="${action}"]`).first().click();
  const go = view => page.locator(`.workspace-nav [data-view="${view}"]`).click();
  await page.goto(base); await page.locator('.dashboard').waitFor();
  await page.locator(`[data-action="open-project"][data-id="${p.id}"]`).first().click();
  await go('edit');
  await click('pipeline-render'); await page.locator('#assembly-form').waitFor();
  await page.locator('[name="visual-0"]').selectOption(first);
  await page.screenshot({ path: path.join(output, 'assembly-desktop.png') });
  await page.locator('button[form="assembly-form"]').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.match(await page.locator('.timeline').textContent(), /角色定稿/);
  assert.equal((await api(projectRoute)).assembly.shots[0].visualId, first);
  p = await api(projectRoute); await upload('更新的实验版.png');
  await page.reload(); await page.locator('.dashboard').waitFor(); await go('edit');
  assert.match(await page.locator('.timeline').textContent(), /角色定稿/);
  await click('pipeline-assembly'); await page.locator('[name="visual-0"]').selectOption(p.assets.at(-1).id);
  await click('close-modal'); assert.equal((await api(projectRoute)).assembly.shots[0].visualId, first);
  await page.setViewportSize({ width: 390, height: 844 });
  await click('pipeline-assembly');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, 'assembly-mobile.png') });
  await click('close-modal');
  await go('jobs'); await page.locator('.task-feedback').waitFor();
  assert.match(await page.locator('.task-feedback').textContent(), /服务商异常/);
  assert.equal(await page.getByRole('button', { name: '恢复原任务', exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.locator('.job-row').screenshot({ path: path.join(output, 'recovery-mobile.png') });
  queryFailure = false;
  await click('pipeline-poll-job');
  await page.locator('[data-action="pipeline-import-job"]').waitFor();
  assert.equal(submits, 1);
  await click('pipeline-import-job');
  await page.getByRole('button', { name: '采用素材', exact: true }).waitFor({ state: 'hidden' });
  assert.equal((await api(projectRoute)).assembly.shots[0].visualId, first);
  assert.equal((await api(projectRoute)).assets.length, 4);
  await go('edit'); await click('pipeline-unlock-assembly'); await page.locator('#confirm-action').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.equal((await api(projectRoute)).assembly, null);
  assert.deepEqual(errors, []);
  console.log('PASS: assembly selection, persistence, cancellation, frozen versions, recovery without resubmission, desktop and mobile');
} finally {
  await browser?.close(); server.closeAllConnections(); mock.closeAllConnections();
  await Promise.all([new Promise(r => server.close(r)), new Promise(r => mock.close(r))]);
  await rm(workspace, { recursive: true, force: true });
}
