import { createPipeline } from './pipeline.js';
import { createWorkflow } from './workflow.js';
import { createWorkbenchControls } from './workbench-controls.js';
import { createSkills } from './skill-library.js';
import { createDashboard } from './dashboard.js';
import { mergeProject } from './project-merge.js';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
const icons = () => window.lucide?.createIcons();
const state = { token: '', projects: [], config: { profiles: [], activeProfileId: '' }, reference: {}, project: null, view: 'home', lastProjectView: 'brief', assetTab: 'image', dirty: false, configDirty: false, busy: false };
const steps = [['brief', '项目简报'], ['script', '脚本'], ['shots', '分镜'], ['assets', '提示词与素材'], ['modeling', '建模渲染'], ['workflow', '制作工作流'], ['edit', '剪辑合成'], ['export', '审核导出']];
const types = { image: '图片', video: '视频', audio: '音频', model3d: '3D 渲染' };
let toastTimer;
let savePromise;
let configSavePromise;
let actionBusy = false;
let modalBusy = false;
let projectSwitchPromise;
const projectViews = new Map();
const projectBases = new WeakMap();
function rememberProject() {
  if (state.project) projectViews.set(state.project.id, { lastProjectView: state.lastProjectView, assetTab: state.assetTab });
}
function selectProject(project) {
  state.project = project; state.dirty = false;
  const previous = projectViews.get(project.id);
  state.lastProjectView = previous?.lastProjectView || 'brief'; state.assetTab = previous?.assetTab || 'image';
  pipeline.resetProject();
  try { sessionStorage.setItem('workbench-project', project.id); } catch { }
}
function lockEditing(locked) { $('#app').inert = locked; $('#modal').inert = locked; }

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const el = $('#toast'); el.textContent = message; el.className = `visible${error ? ' error' : ''}`;
  toastTimer = setTimeout(() => { el.className = ''; }, error ? 7000 : 3300);
}

async function api(url, { method = 'GET', body, raw = false, headers = {} } = {}) {
  const response = await fetch(url, { method, headers: { ...(method !== 'GET' ? { 'X-Workflow-Token': state.token } : {}), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body ? { body: raw ? body : JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 409 && result.error === 'Project changed elsewhere. Reload it before saving.') { const error = new Error('项目已在其他页面更新，当前内容已保留。'); error.projectConflict = true; throw error; }
    throw new Error(translateError(result.error || `请求失败（${response.status}）`));
  }
  const project = result.project || result;
  if (project?.id && Array.isArray(project.shots) && Array.isArray(project.assets)) projectBases.set(project, structuredClone(project));
  return result;
}

function translateError(message) {
  if (/^Shot .+ needs an imported image or video before rendering\.$/.test(message)) return '有镜头缺少图片或视频，请先导入并关联画面素材。';
  const messages = {
    'Add between 1 and 120 shots before rendering.': '合成前请添加 1 至 120 个镜头。',
    'This project already has an active render.': '本项目已有合成任务正在执行，请等待完成。',
    'This task is already being processed.': '此任务正在处理中，请稍后刷新。',
    'Choose an API profile for this capability.': '请先为当前环节保存一个接口配置。',
    'Enter the complete poll URL before submitting an asynchronous task.': '提交异步任务前，请填写完整查询地址。',
    'Submission and poll URLs must use the same origin to protect API credentials.': '提交和查询地址必须使用相同的协议、域名和端口。',
    'Enter a generation prompt.': '请填写生成提示词。',
    'The configured result field is empty or is not a string.': '响应中的素材字段为空或不是字符串，请检查结果字段路径。',
    'Local composition is limited to 10 minutes per render.': '当前单次本地合成最长为 10 分钟。',
    'Choose an API profile first.': '请先保存并选择一个 API 配置。',
    'Enter a model name before calling the API.': '请填写模型名称。',
    'This API profile has no saved key.': '当前配置还没有保存 API 密钥。',
    'API endpoint must be a complete URL.': '请填写完整的 API 请求地址。',
    'The API request failed or timed out. Check the URL, protocol and network.': '接口请求失败或超时，请检查地址、请求格式和网络。',
    'The response field was not found. Check responsePath.': '没有找到响应文本，请检查配置中的响应字段路径。',
    'The API did not return valid JSON.': '接口没有返回有效 JSON，请检查请求地址和协议。',
    'Request template must be valid JSON.': '请求模板不是有效 JSON。',
    'Write a script before approving it.': '请填写并保存脚本后再审核。',
    'Approve the script before generating the storyboard.': '请先审核脚本，再生成分镜。',
    'Storyboard approval requires an approved script, complete scenes and matching duration.': '请先审核脚本，并补齐各镜场景、画面，确保分镜总时长与目标一致。',
    'Asset approval requires approved storyboard, approved shots and visual assets for every shot.': '请先审核分镜，将每个镜头标为通过，并为每镜导入图片或视频。',
    'Reload the workbench before saving.': '服务已重新启动，请刷新页面后重试。',
  };
  return messages[message] || message;
}

function projectUrl(suffix = '') { return `/api/projects/${state.project.id}${suffix}`; }
function totalDuration() { return state.project.shots.reduce((sum, shot) => sum + Number(shot.duration || 0), 0); }
function setDirty() { state.dirty = true; const marker = $('#save-state'); if (marker) marker.textContent = '有未保存更改'; }
function markChanged(stage) {
  const p = state.project;
  if (stage === 'brief' || stage === 'script') p.reviews.script = false;
  if (['brief', 'script', 'shots'].includes(stage)) p.reviews.storyboard = false;
  p.reviews.assets = false; setDirty();
}
async function saveProject(showToast = false) {
  if (savePromise) return savePromise;
  if (!state.project || !state.dirty) { if (showToast) toast('项目已保存'); return; }
  lockEditing(true);
  savePromise = (async () => {
    const local = state.project;
    try { state.project = await api(projectUrl(), { method: 'PUT', body: local }); }
    catch (error) {
      if (!error.projectConflict || !projectBases.has(local)) throw error;
      const remote = await api(projectUrl());
      const merged = mergeProject(projectBases.get(local), local, remote);
      state.project = await api(projectUrl(), { method: 'PUT', body: merged });
    }
    state.dirty = false;
    const found = state.projects.find(p => p.id === state.project.id);
    if (found) Object.assign(found, { title: state.project.title, updatedAt: state.project.updatedAt });
    if ($('#save-state')) $('#save-state').textContent = '已保存到本机';
    if (showToast) toast('项目已保存');
  })();
  try { await savePromise; } finally { savePromise = null; lockEditing(false); }
}
async function saveConfig(showToast = false) {
  if (configSavePromise) return configSavePromise;
  if (!state.configDirty) { if (showToast) toast('配置已保存'); return; }
  lockEditing(true);
  configSavePromise = (async () => { state.config = await api('/api/config', { method: 'PUT', body: state.config }); state.configDirty = false; if (showToast) toast('API 配置已保存'); })();
  try { await configSavePromise; } finally { configSavePromise = null; lockEditing(false); }
}
async function beforeNavigate() {
  await saveProject();
  if (state.view === 'settings') await saveConfig();
}
async function navigate(view) {
  await beforeNavigate();
  if (steps.some(([id]) => id === state.view)) state.lastProjectView = state.view;
  state.view = view;
  if (view === 'skills') await skills.load();
  if (['home', 'image', 'video', 'jobs', 'monitor'].includes(view)) await pipeline.refreshJobs();
  if (steps.some(([id]) => id === view)) state.lastProjectView = view;
  render(); if (view === 'assets') await pipeline.refreshJobs(); if (view === 'edit') await pipeline.refreshRender(); window.scrollTo(0, 0);
}
async function openProject(id) {
  if (projectSwitchPromise) return projectSwitchPromise;
  projectSwitchPromise = (async () => {
    await beforeNavigate(); rememberProject(); lockEditing(true);
    try {
      const project = await api(`/api/projects/${id}`);
      selectProject(project); state.view = 'brief'; render(); window.scrollTo(0, 0);
    } finally { lockEditing(false); }
  })();
  try { await projectSwitchPromise; } finally { projectSwitchPromise = null; }
}
function button(action, label, symbol, cls = '', extra = '') { return `<button class="${cls}" data-action="${action}" ${extra}>${symbol ? icon(symbol) : ''}${label}</button>`; }
function iconButton(action, title, symbol, extra = '') { return button(action, '', symbol, 'icon quiet', `title="${esc(title)}" aria-label="${esc(title)}" ${extra}`); }
function field(label, name, value, options = {}) {
  const attrs = `${options.scope ? `data-${options.scope}="${name}"` : `name="${name}"`} ${options.required ? 'required' : ''} ${options.readonly ? 'readonly' : ''}`;
  const id = options.id || `f-${options.scope || 'form'}-${name}-${options.index ?? ''}`;
  let input;
  if (options.select) input = `<select id="${id}" ${attrs}>${options.select.map(item => { const [key, text] = Array.isArray(item) ? item : [item, item]; return `<option value="${esc(key)}" ${value === key ? 'selected' : ''}>${esc(text)}</option>`; }).join('')}</select>`;
  else if (options.textarea) input = `<textarea id="${id}" ${attrs} ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''} class="${options.class || ''}" rows="${options.rows || 4}">${esc(value)}</textarea>`;
  else input = `<input id="${id}" ${attrs} type="${options.type || 'text'}" value="${esc(value)}" ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''} ${options.type === 'number' ? `min="${options.min ?? 1}" max="${options.max ?? 600}" step="${options.step ?? 1}"` : ''} ${options.type === 'password' ? 'autocomplete="new-password" spellcheck="false"' : ''}>`;
  return `<div class="field${options.full ? ' full' : ''}"><label for="${id}">${label}</label>${input}</div>`;
}
function briefFields(brief, scope = '') {
  return `${field('创意与内容', 'idea', brief.idea, { scope, textarea: true, full: true, placeholder: '故事、人物、场景或产品内容' })}
  ${field('目标时长 / 秒', 'duration', brief.duration || 30, { scope, type: 'number', min: 3 })}
  ${field('画幅', 'aspectRatio', brief.aspectRatio || '9:16', { scope, select: [['9:16', '9:16 · 竖屏'], ['16:9', '16:9 · 横屏'], ['1:1', '1:1 · 方形'], ['4:3', '4:3'], ['3:4', '3:4']] })}
  ${field('计划镜头数', 'shotCount', brief.shotCount || 5, { scope, type: 'number', max: 120 })}
  ${field('目标观众', 'audience', brief.audience, { scope, placeholder: '例如：短视频观众' })}
  ${field('视觉风格与角色设定', 'style', brief.style, { scope, textarea: true, full: true, rows: 3, placeholder: '角色外观、服装、道具、色彩和画面风格' })}`;
}

function referenceFigure() {
  const asset = state.project?.assets.find(a => a.kind === 'image');
  if (!asset) return '';
  return `<figure class="reference"><img src="${esc(asset.url)}" alt="${esc(asset.name)}" loading="lazy"><figcaption><span>${esc(asset.name)} · 当前项目素材</span></figcaption></figure>`;
}
function sidebar() {
  return dashboard.sidebar();
}
function header() {
  if (dashboard.isSection(state.view)) return dashboard.header();
  const settings = state.view === 'settings'; const p = state.view === 'home' ? null : state.project;
  return `<header class="page-head"><div class="section-head"><div><div class="eyebrow">${settings ? '连接管理' : '生产工作台 / 半自动'}</div><h1>${settings ? 'API 配置' : p ? esc(p.title) : '视频工作流'}</h1><div class="subline">${settings ? `<span>${state.config.profiles.length} 个接口配置</span><span>·</span><span>按制作环节独立选择</span>` : p ? `<span>${esc(p.brief.aspectRatio)}</span><span>·</span><span>${p.brief.duration} 秒</span><span>·</span><span>${p.shots.length} 个镜头</span><span>·</span><span id="save-state">${state.dirty ? '有未保存更改' : '已保存到本机'}</span>` : '<span>本地项目</span><span>·</span><span>通用素材包</span>'}</div></div><div class="actions">${settings ? button('save-config', '保存配置', 'save', 'primary') : p ? button('save-project', '保存', 'save') + button('go-export', '导出素材包', 'package', 'primary') : button('new-project', '新建项目', 'plus', 'primary')}</div></div></header>`;
}
function render() {
  $('#app').innerHTML = `<div class="shell">${sidebar()}<main class="main"><div class="workspace-bar"><span>工作空间 <span class="muted">/ ${esc(dashboard.title())}</span></span><span class="local"><i></i> 本地工作台</span></div>${header()}${state.project && steps.some(([id]) => id === state.view) ? `<nav class="steps" aria-label="制作阶段">${steps.map(([id, title], index) => `<button class="step${state.view === id ? ' active' : ''}" data-action="view" data-view="${id}" ${state.view === id ? 'aria-current="step"' : ''}><b>${index + 1}</b>${title}</button>`).join('')}</nav>` : ''}<div class="content"><section id="background-tasks" aria-label="后台生成任务" hidden></section>${dashboard.isSection(state.view) ? dashboard.view() : state.view === 'skills' ? skills.view() : state.view === 'settings' ? pipeline.settingsView() : !state.project ? dashboard.empty() : ({ brief: briefView, script: scriptView, shots: shotsView, assets: assetsView, modeling: modelingView, workflow: workflow.view, edit: pipeline.editView, export: exportView }[state.view] || briefView)()}</div></main></div>`;
  controls.enhance(); icons(); bindInputs(); pipeline.bind(); workflow.bind(); dashboard.bind();
}
function briefView() {
  const p = state.project;
  return `<div class="work-area"><section><div class="section-head"><h2>项目简报</h2><span class="badge">创作规格</span></div><div class="fields">${field('项目名称', 'title', p.title, { scope: 'project', full: true })}${briefFields(p.brief, 'brief')}</div><div class="gap-top row end">${button('go-script', '进入脚本', 'arrow-right', 'primary')}</div></section><aside class="aside-section">${referenceFigure()}<div><h3>项目进度</h3><dl class="facts"><div><dt>脚本</dt><dd>${p.reviews.script ? '已审核' : p.script ? '待审核' : '待编写'}</dd></div><div><dt>分镜</dt><dd>${p.shots.length} 镜 / ${Math.round(totalDuration() * 100) / 100} 秒</dd></div><div><dt>已导入素材</dt><dd>${p.assets.length} 项</dd></div><div><dt>目标画幅</dt><dd>${esc(p.brief.aspectRatio)}</dd></div></dl></div></aside></div>`;
}
function scriptView() {
  const p = state.project;
  return `<div class="work-area"><section><div class="section-head"><h2>脚本</h2><span class="badge ${p.reviews.script ? 'green' : 'amber'}">${p.reviews.script ? '已审核' : '待审核'}</span></div><div class="editor-toolbar">${button('generate-script', '生成 / 导入', 'sparkles')}${button('copy-script-prompt', '复制脚本提示词', 'copy', 'quiet')}</div>${field('脚本文本', 'script', p.script, { scope: 'project', textarea: true, full: true, class: 'script', placeholder: '粘贴或编写脚本' })}<div class="row between gap-top"><span class="small-text muted" id="script-length">${p.script.length} 字符</span><div class="actions">${button('save-project', '保存', 'save')}${button('approve-script', p.reviews.script ? '取消审核' : '审核通过', p.reviews.script ? 'rotate-ccw' : 'check', 'primary')}</div></div></section><aside class="aside-section"><div><h3>本片规格</h3><dl class="facts"><div><dt>时长</dt><dd>${p.brief.duration} 秒</dd></div><div><dt>镜头</dt><dd>${p.brief.shotCount} 镜</dd></div><div><dt>受众</dt><dd>${esc(p.brief.audience || '未指定')}</dd></div></dl></div><div class="band"><h3>创意</h3><p class="small-text muted">${esc(p.brief.idea || '尚未填写')}</p><h3>风格与角色</h3><p class="small-text muted">${esc(p.brief.style || '尚未填写')}</p></div></aside></div>`;
}
function shotsView() {
  const p = state.project; let start = 0;
  const total = Math.round(totalDuration() * 100) / 100;
  return `<section><div class="section-head"><div class="row"><h2>分镜表</h2><span class="badge ${p.reviews.storyboard ? 'green' : 'amber'}">${p.reviews.storyboard ? '已审核' : '待审核'}</span><span class="small-text muted" id="shot-totals">${p.shots.length} 镜 · ${total} / ${p.brief.duration} 秒</span></div><div class="actions">${button('generate-storyboard', '生成 / 导入', 'sparkles')}${button('add-shot', '添加镜头', 'plus')}</div></div>${Math.abs(total - p.brief.duration) > .1 ? `<div class="notice">分镜总时长为 ${total} 秒，目标为 ${p.brief.duration} 秒。</div>` : ''}<div class="shot-list">${p.shots.map((shot, index) => { const from = start; start += Number(shot.duration); return shotView(shot, index, from, start); }).join('')}</div><div class="toolbar-sticky row between"><span class="small-text muted">${p.shots.filter(s => s.status === 'approved').length} / ${p.shots.length} 个镜头已通过</span><div class="actions">${button('save-project', '保存分镜', 'save')}${button('approve-storyboard', p.reviews.storyboard ? '取消审核' : '分镜审核通过', 'check', 'primary')}</div></div></section>`;
}
const effectTypes = [['flash', '闪白'], ['shake', '震屏'], ['grain', '颗粒'], ['glitch', '故障'], ['lightleak', '漏光'], ['particles', '粒子']];
function effectEditor(shot, index) {
  const list = Array.isArray(shot.effects) ? shot.effects : [];
  const intensity = list.length ? Math.round(list.reduce((sum, e) => sum + Number(e.intensity || 0), 0) / list.length * 100) / 100 : 0.6;
  const chips = effectTypes.map(([type, label]) => {
    const on = list.some(e => e.type === type);
    return `<button type="button" data-effect-toggle="${type}" data-index="${index}" aria-pressed="${on}" style="padding:5px 11px;border-radius:999px;border:1px solid ${on ? '#3f7fb3' : '#333a44'};background:${on ? 'rgba(70,150,220,0.22)' : 'transparent'};color:${on ? '#a9d8ff' : '#98a2ae'};font-size:12px;cursor:pointer;margin:0 6px 6px 0">${label}</button>`;
  }).join('');
  return `<div class="field full"><label>特效（渲染时叠加）</label><div style="display:flex;flex-wrap:wrap;align-items:center">${chips}<input type="range" min="0" max="1" step="0.05" value="${intensity}" data-effect-intensity data-index="${index}" aria-label="镜头 ${index + 1} 特效强度" style="width:120px;margin-left:8px"></div></div>`;
}
function shotView(shot, index, from, end) {
  shot = { ...shot, scene: shot.scene || `镜头${index + 1}` };
  const f = (label, name, options = {}) => field(label, name, shot[name] && typeof shot[name] === 'object' ? JSON.stringify(shot[name], null, 2) : shot[name], { scope: 'shot', index, id: `shot-${index}-${name}`, ...options });
  return `<article class="shot" data-shot-index="${index}"><div class="shot-heading"><span class="shot-number">${String(index + 1).padStart(2, '0')}</span><span class="title">${esc(shot.scene || '未命名镜头')}</span><span class="time">${Number(from.toFixed(2))}–${Number(end.toFixed(2))} s</span><select class="shot-status" data-shot="status" aria-label="镜头 ${index + 1} 状态">${[['todo', '待制作'], ['working', '制作中'], ['review', '待审核'], ['approved', '已通过']].map(([value, label]) => `<option value="${value}" ${value === shot.status ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="shot-body">${f('场景名称', 'scene')}${f('时长 / 秒', 'duration', { type: 'number', min: .01, step: .01 })}${f('画面描述', 'visual', { textarea: true })}${f('旁白 / 对白', 'narration', { textarea: true })}${f('主体引用', 'subjectRef')}${f('景别', 'shotSize')}${f('主体动作', 'action', { textarea: true })}${f('景别与运镜', 'camera', { textarea: true })}${f('字幕', 'subtitle', { textarea: true })}${f('转场', 'transition')}${effectEditor(shot, index)}${f('音频说明', 'audio', { textarea: true })}<details><summary>生成提示词</summary><div class="fields">${f('图片 / 首帧提示词', 'imagePrompt', { textarea: true, full: true })}${f('首帧提示词（可覆盖）', 'firstFramePrompt', { textarea: true, full: true })}${f('负面提示词', 'negativePrompt', { textarea: true, full: true })}${f('视频提示词', 'videoPrompt', { textarea: true, full: true })}${f('音效与音乐提示词', 'soundPrompt', { textarea: true, full: true })}${f('生成工具', 'tool')}</div></details></div><div class="shot-footer"><span class="small-text muted">${esc(shot.id)} · ${state.project.assets.filter(a => a.shotId === shot.id).length} 项素材</span><div class="actions">${iconButton('shot-up', '上移镜头', 'arrow-up', `data-index="${index}" ${index === 0 ? 'disabled' : ''}`)}${iconButton('shot-down', '下移镜头', 'arrow-down', `data-index="${index}" ${index === state.project.shots.length - 1 ? 'disabled' : ''}`)}${iconButton('delete-shot', '删除镜头', 'trash-2', `data-index="${index}"`)}</div></div></article>`;
}
function assetTabs(kind) {
  return `<div class="tabs" role="tablist">${Object.entries(types).map(([id, label]) => {
    const count = state.project.assets.filter(asset => id === 'model3d' ? asset.capability === 'model3d' : asset.kind === id && asset.capability !== 'model3d').length;
    const symbol = { image: 'image', video: 'video', audio: 'audio-lines', model3d: 'box' }[id];
    return `<button class="${kind === id ? 'active' : ''}" role="tab" aria-selected="${kind === id}" data-action="asset-tab" data-kind="${id}">${icon(symbol)}${label}<span class="badge">${count}</span></button>`;
  }).join('')}</div>`;
}
function model3dAssets() {
  return state.project.assets.filter(asset => asset.capability === 'model3d');
}
function modelingView() {
  const p = state.project;
  const assets = model3dAssets();
  return `<section><div class="section-head"><div><h2>建模渲染</h2><span class="small-text muted">3D 素材来源</span></div><div class="actions">${button('import-modeling', '导入 3D 渲染', 'upload', 'primary')}</div></div><div class="notice">工作台负责「用」3D，不负责「建」3D：在 Blender / VRoid / UE 里渲出透明 WebM 或 PNG 序列，导入后关联到镜头即可。</div><div class="band"><div class="section-head"><h3>接入四步</h3></div><ol class="model-steps" style="line-height:1.9;padding-left:20px;font-size:13px"><li><b>渲染</b>：Blender 输出 PNG RGBA 序列或 VP9 透明 WebM（mp4 不支持透明）。</li><li><b>导入</b>：点右上角「导入 3D 渲染」，文件会打上 3D 标记。</li><li><b>关联</b>：素材卡片上选择镜头，或在「提示词与素材 → 3D 渲染」里管理。</li><li><b>合成</b>：剪辑合成时与实拍/生成素材叠加，加特效、调色。</li></ol></div><div class="band"><div class="section-head"><h3>已导入 3D 素材</h3><span class="badge">${assets.length} 项</span></div>${assets.length ? `<div class="asset-grid">${assets.slice().reverse().map(assetView).join('')}</div>` : `<div class="empty">${icon('box')}<h3>还没有 3D 渲染素材</h3><p>透明 WebM / PNG 序列 · 单个不超过 150 MB</p>${button('import-modeling', '导入 3D 渲染', 'upload')}</div>`}</div></section>`;
}
function modelingAssetsView() {
  const p = state.project;
  const assets = model3dAssets();
  return `<section><div class="section-head"><h2>提示词与素材</h2><div class="actions">${button('import-modeling', '导入 3D 渲染', 'upload')}</div></div>${assetTabs('model3d')}<div class="band"><div class="section-head"><h3>3D 渲染素材</h3><span class="badge">Blender / VRoid / UE</span></div>${assets.some(() => true) ? `<div class="asset-grid">${assets.slice().reverse().map(assetView).join('')}</div>` : `<div class="empty">${icon('box')}<h3>暂无 3D 素材</h3><p>导出透明 WebM，或 PNG 序列打包后导入</p>${button('import-modeling', '导入 3D 渲染', 'upload')}</div>`}</div><div class="band"><div class="section-head"><h3>提示</h3></div><p class="small-text muted">3D 素材是「镜头画面来源」之一，导入后可在分镜里作为首帧/视频素材使用；渲染时与其它素材同处一条时间线。</p></div></section>`;
}
function assetsView() {
  const kind = state.assetTab;
  if (kind === 'model3d') return modelingAssetsView();
  const p = state.project; const key = { image: 'imagePrompt', video: 'videoPrompt', audio: 'soundPrompt' }[kind];
  return `<section><div class="section-head"><h2>提示词与素材</h2><div class="actions">${button('fill-prompts', '整理提示词', 'list-plus')}${button('workflow-captions', '导入字幕', 'captions')}${button('import-asset', '导入素材', 'upload')}</div></div><div class="tabs" role="tablist">${Object.entries(types).map(([id, label]) => `<button class="${kind === id ? 'active' : ''}" role="tab" aria-selected="${kind === id}" data-action="asset-tab" data-kind="${id}">${icon({ image: 'image', video: 'video', audio: 'audio-lines', model3d: 'box' }[id])}${label}<span class="badge">${p.assets.filter(a => id === 'model3d' ? a.capability === 'model3d' : a.kind === id).length}</span></button>`).join('')}</div>${pipeline.generationToolbar(kind)}<div class="band"><div class="section-head"><h3>${types[kind]}素材</h3><span class="badge">API / 手动导入</span></div>${p.assets.some(a => a.kind === kind && a.capability !== 'model3d') ? `<div class="asset-grid">${p.assets.filter(a => a.kind === kind && a.capability !== 'model3d').slice().reverse().map(assetView).join('')}</div>` : `<div class="empty">${icon({ image: 'image-plus', video: 'film', audio: 'audio-lines' }[kind])}<h3>暂无${types[kind]}素材</h3><p>PNG / JPEG / WebP · MP4 / WebM · WAV / MP3 / OGG</p>${button('import-asset', `导入${types[kind]}`, 'upload')}</div>`}</div><div class="band" id="generation-jobs">${pipeline.jobsView()}</div><div class="band"><div class="section-head"><h3>逐镜${types[kind]}提示词</h3>${button('copy-all-prompts', '全部复制', 'copy', 'quiet small')}</div>${p.shots.map((shot, index) => `<div class="prompt-line" data-shot-index="${index}"><span class="no">镜头 ${String(index + 1).padStart(2, '0')}</span><textarea data-shot="${key}" aria-label="镜头 ${index + 1} ${types[kind]}提示词" placeholder="${esc(shot.scene || '填写提示词')}">${esc(shot[key])}</textarea>${iconButton('copy-prompt', '复制提示词', 'copy', `data-index="${index}" data-key="${key}"`)}</div>`).join('')}</div></section>`;
}
function assetView(asset) {
  const media = asset.kind === 'image' ? `<button type="button" class="asset-image-button" data-action="workbench-preview-asset" data-id="${esc(asset.id)}" aria-label="预览 ${esc(asset.name)}"><img src="${esc(asset.url)}" alt="${esc(asset.name)}" loading="lazy"></button>` : asset.kind === 'video' ? `<video src="${esc(asset.url)}" controls preload="metadata"></video>` : `<audio src="${esc(asset.url)}" controls preload="metadata"></audio>`;
  return `<article class="asset-item"><div class="asset-media">${media}</div><div class="asset-info"><strong>${esc(asset.name)}</strong><div class="row between"><select data-asset-shot="${esc(asset.id)}" aria-label="${esc(asset.name)} 关联镜头"><option value="" ${!asset.shotId ? 'selected' : ''}>项目公共素材</option>${state.project.shots.map((s, index) => `<option value="${esc(s.id)}" ${s.id === asset.shotId ? 'selected' : ''}>${String(index + 1).padStart(2, '0')} · ${esc(s.scene || s.id)}</option>`).join('')}</select>${asset.kind === 'audio' ? `<select data-audio-role="${esc(asset.id)}" aria-label="音轨用途">${[['voice', '配音'], ['music', '背景音乐'], ['sfx', '音效']].map(([key, label]) => `<option value="${key}" ${key === (asset.audioRole || asset.capability || (asset.shotId ? 'sfx' : 'music')) ? 'selected' : ''}>${label}</option>`).join('')}</select>` : ''}${iconButton('delete-asset', '移除素材', 'trash-2', `data-id="${esc(asset.id)}"`)}</div></div></article>`;
}
function exportView() {
  const p = state.project; const missing = p.shots.filter(s => !p.assets.some(a => a.shotId === s.id && ['image', 'video'].includes(a.kind))).length;
  const reviewed = Object.values(p.reviews).filter(Boolean).length;
  return `<div class="work-area"><section><div class="section-head"><h2>制作审核</h2><span class="badge ${reviewed === 3 ? 'green' : 'amber'}">${reviewed} / 3 已审核</span></div>${[['script', '脚本审核', '内容、对白和叙事节奏'], ['storyboard', '分镜审核', '镜头、画面、动作和总时长'], ['assets', '素材审核', '角色一致性、画面与声音质量']].map(([key, label, detail]) => `<label class="check-row"><input type="checkbox" data-review="${key}" ${p.reviews[key] ? 'checked' : ''}><div><strong>${label}</strong><span>${detail}</span></div></label>`).join('')}<div class="band gap-top"><div class="section-head"><h2>通用素材包</h2><span class="badge">ZIP</span></div>${missing ? `<div class="notice">${missing} 个镜头尚未关联画面素材。当前可导出制作草稿。</div>` : ''}<ul class="export-list">${[['file-text', '项目简报与脚本', 'MD'], ['table-2', '分镜与镜头清单', 'JSON / CSV'], ['list', '各镜头生成提示词', 'MD'], ['images', `已导入素材（${p.assets.length} 项）`, '原文件'], ['captions', '字幕草稿 · 按镜头计时', 'SRT'], ['clipboard-check', '审核记录与剪辑清单', 'MD / JSON']].map(([i, label, ext]) => `<li>${icon(i)}<span>${label}</span><span class="badge">${ext}</span></li>`).join('')}</ul><div class="gap-top">${button('export-package', '导出通用素材包', 'package', 'primary')}</div><div id="export-result" class="gap-top"></div></div></section><aside class="aside-section"><div><h3>交付状态</h3><dl class="facts"><div><dt>分镜总时长</dt><dd>${Number(totalDuration().toFixed(2))} 秒</dd></div><div><dt>目标时长</dt><dd>${p.brief.duration} 秒</dd></div><div><dt>通过镜头</dt><dd>${p.shots.filter(s => s.status === 'approved').length} / ${p.shots.length}</dd></div><div><dt>素材</dt><dd>${p.assets.length} 项</dd></div><div><dt>成片</dt><dd>${button('pipeline-open-edit', '查看合成', 'film', 'quiet small')}</dd></div><div><dt>字幕时间</dt><dd>分镜草稿</dd></div></dl></div></aside></div>`;
}
function bindInputs() {
  $$('[data-asset-shot]').forEach(el => el.addEventListener('change', async () => {
    const selected = el.value;
    try {
      await saveProject(); lockEditing(true);
      state.project = await api(projectUrl(`/assets/${el.dataset.assetShot}`), { method: 'PATCH', body: { shotId: selected, revision: state.project.revision } });
      render(); toast('素材关联已更新');
    } catch (error) { el.value = state.project.assets.find(a => a.id === el.dataset.assetShot)?.shotId || ''; toast(error.message, true); }
    finally { lockEditing(false); }
  }));
  $$('[data-project]').forEach(el => el.addEventListener('input', () => { state.project[el.dataset.project] = el.value; markChanged(el.dataset.project === 'script' ? 'script' : 'brief'); if (el.dataset.project === 'script' && $('#script-length')) $('#script-length').textContent = `${el.value.length} 字符`; }));
  $$('[data-brief]').forEach(el => el.addEventListener('input', () => { state.project.brief[el.dataset.brief] = el.type === 'number' ? Number(el.value) : el.value; markChanged('brief'); }));
  $$('[data-shot]').forEach(el => el.addEventListener('input', () => { const index = Number(el.closest('[data-shot-index]').dataset.shotIndex); const key = el.dataset.shot; state.project.shots[index][key] = key === 'duration' ? Number(el.value) : el.value; markChanged(key === 'status' ? 'assets' : 'shots'); if ($('#shot-totals')) $('#shot-totals').textContent = `${state.project.shots.length} 镜 · ${Number(totalDuration().toFixed(2))} / ${state.project.brief.duration} 秒`; }));
  $$('[data-review]').forEach(el => el.addEventListener('change', async () => { const value = el.checked; try { await saveProject(); state.project.reviews[el.dataset.review] = value; if (!value) { if (el.dataset.review === 'script') state.project.reviews.storyboard = false; state.project.reviews.assets = false; } setDirty(); await saveProject(); render(); } catch (error) { state.project.reviews[el.dataset.review] = !value; el.checked = !value; toast(error.message, true); } }));
  $$('[data-effect-toggle]').forEach(el => el.addEventListener('click', () => {
    const index = Number(el.dataset.index);
    const shot = state.project.shots[index];
    const type = el.dataset.effectToggle;
    const list = Array.isArray(shot.effects) ? shot.effects.slice() : [];
    const at = list.findIndex(e => e.type === type);
    if (at >= 0) list.splice(at, 1);
    else list.push({ type, at: 0, duration: 0.4, intensity: 0.6 });
    shot.effects = list;
    setDirty();
    render();
  }));
  $$('[data-effect-intensity]').forEach(el => el.addEventListener('input', () => {
    const index = Number(el.dataset.index);
    const shot = state.project.shots[index];
    const value = Number(el.value);
    shot.effects = (Array.isArray(shot.effects) ? shot.effects : []).map(effect => ({ ...effect, intensity: value }));
    setDirty();
  }));
}
function showModal(title, body, footer = '', wide = false) {
  const dialog = $('#modal'); dialog.className = wide ? 'wide' : '';
  dialog.innerHTML = `<div class="modal-head"><h2>${title}</h2>${iconButton('close-modal', '关闭', 'x')}</div><div class="modal-body">${body}<div id="modal-error" class="error-banner gap-top" role="alert"></div></div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}`;
  if (!dialog.open) dialog.showModal(); icons();
}
function modalError(error) { const el = $('#modal-error'); if (el) el.textContent = error.message || error; else toast(error.message || error, true); }
function newProjectDialog() {
  showModal('新建视频项目', `<form id="new-project-form"><div class="fields">${field('项目名称', 'title', '', { full: true, required: true, placeholder: '填写视频项目名称' })}${briefFields({ duration: 30, shotCount: 5, aspectRatio: '9:16' })}</div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="new-project-form">${icon('plus')}建立项目</button>`);
  $('#new-project-form').addEventListener('submit', async event => {
    event.preventDefault(); const submit = $('button[form="new-project-form"]'); submit.disabled = true;
    try {
      await beforeNavigate(); const data = Object.fromEntries(new FormData(event.target));
      const p = await api('/api/projects', { method: 'POST', body: { title: data.title, brief: { ...data, duration: Number(data.duration), shotCount: Number(data.shotCount) } } });
      rememberProject(); state.projects.unshift({ id: p.id, title: p.title, updatedAt: p.updatedAt }); selectProject(p); state.view = 'brief'; $('#modal').close(); render(); toast('项目已建立');
    } catch (error) { modalError(error); } finally { submit.disabled = false; }
  });
}
async function generationDialog(stage) {
  await saveProject(); const prompts = await api(projectUrl('/prompts'));
  const canGenerate = true;
  const profiles = state.config.profiles.filter(p => !p.capability || p.capability === 'text');
  showModal(stage === 'script' ? '生成 / 导入脚本' : '生成 / 导入分镜', `<div class="fields">${field('API 配置', 'profileId', state.config.activeProfileId, { select: profiles.length ? profiles.map(p => [p.id, `${p.name} · ${p.model || '未填写模型'}`]) : [['', '尚未配置 API']] })}<div class="field"><label>请求状态</label><div class="row" id="generation-status"><span class="badge">尚未调用</span></div></div>${field('生成提示词', 'prompt', prompts[stage], { textarea: true, full: true, rows: 5 })}</div><div class="row between gap-top">${button('copy-generation-prompt', '复制提示词', 'copy', 'quiet')}<button id="run-generation" class="primary" ${!profiles.length || !canGenerate ? 'disabled' : ''}>${icon('sparkles')}调用 API</button></div>${!canGenerate ? '<div class="notice gap-top">脚本审核后可调用 API 生成分镜；现在可手动导入。</div>' : ''}<div class="gap-top">${field(stage === 'script' ? '脚本结果' : '分镜 JSON（shots 数组）', 'result', '', { textarea: true, full: true, class: 'result', placeholder: stage === 'script' ? '粘贴脚本，或等待 API 返回' : '{"shots":[{"id":"shot-01","scene":"开场","duration":6,"visual":"画面描述"}]}' })}</div>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" id="adopt-generation">${icon('check')}采用${stage === 'script' ? '脚本' : '分镜'}</button>`, true);
  $('#run-generation').addEventListener('click', async event => {
    const btn = event.currentTarget; btn.disabled = true; modalBusy = true; $('#modal-error').textContent = ''; $('#generation-status').innerHTML = '<span class="badge amber">正在请求…</span>'; $('#adopt-generation').disabled = true; $('[name="result"]', $('#modal')).disabled = true;
    try {
      const result = await api(projectUrl('/generate'), { method: 'POST', body: { stage, profileId: $('[name="profileId"]', $('#modal')).value, prompt: $('[name="prompt"]', $('#modal')).value } });
      $('[name="result"]', $('#modal')).value = result.text; $('#generation-status').innerHTML = '<span class="badge green">已返回 · 待采用</span>';
    } catch (error) { modalError(error); $('#generation-status').innerHTML = '<span class="badge red">请求失败</span>'; }
    finally { modalBusy = false; btn.disabled = false; $('#adopt-generation').disabled = false; $('[name="result"]', $('#modal')).disabled = false; }
  });
  $('#adopt-generation').addEventListener('click', async event => {
    const btn = event.currentTarget; btn.disabled = true; modalBusy = true;
    try {
      const result = $('[name="result"]', $('#modal')).value.trim(); if (!result) throw new Error('请先填写结果。');
      if (stage === 'script') { state.project.script = result; markChanged('script'); }
      else {
        let parsed; try { parsed = JSON.parse(result.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { throw new Error('分镜 JSON 格式不正确，请检查括号和引号。'); }
        const shots = Array.isArray(parsed) ? parsed : parsed.shots;
        if (!Array.isArray(shots) || !shots.length) throw new Error('结果需要包含非空 shots 数组。');
        const ids = new Set();
        const normalized = shots.map((shot, index) => {
          const id = String(shot.id || `shot-${String(index + 1).padStart(2, '0')}`);
          if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) || ids.has(id)) throw new Error('镜头 ID 必须唯一，且只含英文字母、数字、横线或下划线。');
          ids.add(id); const duration = Number(shot.duration);
          if (!(duration > 0 && duration <= 600)) throw new Error(`镜头 ${index + 1} 需要有效时长（秒）。`);
          return { ...blankShot(id, duration), ...shot, id, duration, status: 'todo' };
        });
        state.project.shots = normalized; markChanged('shots');
      }
      await saveProject(); $('#modal').close(); state.view = stage === 'script' ? 'script' : 'shots'; render(); toast('结果已采用并保存');
    } catch (error) { modalError(error); } finally { modalBusy = false; btn.disabled = false; }
  });
}
function blankShot(id, duration = 5) { return { id, duration, scene: '', narration: '', visual: '', action: '', camera: '', transition: '', imagePrompt: '', firstFramePrompt: '', negativePrompt: '', videoPrompt: '', soundPrompt: '', subtitle: '', subjectRef: '', subjectAssetId: '', firstFrameAssetId: '', selectedVisualId: '', shotSize: '', tool: '', audio: '', status: 'todo', assetPaths: [] }; }
async function copy(value) {
  if (!String(value || '').trim()) { toast('内容为空', true); return; }
  try { await navigator.clipboard.writeText(value); toast('已复制'); } catch { showModal('复制内容', field('文本', 'copy-text', value, { textarea: true, full: true, rows: 10 }), button('close-modal', '关闭', 'x')); $('[name="copy-text"]').select(); }
}
async function approve(stage) {
  await saveProject(); const previous = state.project.reviews[stage]; state.project.reviews[stage] = !previous;
  if (previous) { if (stage === 'script') state.project.reviews.storyboard = false; state.project.reviews.assets = false; }
  setDirty();
  try { await saveProject(); render(); toast(previous ? '已取消审核' : '审核状态已保存'); }
  catch (error) { state.project.reviews[stage] = previous; throw error; }
}
function confirmDialog(title, content, action, options = {}) {
  showModal(title, `<p>${esc(content)}</p>`, `${button('close-modal', '取消', '', 'quiet')}<button class="${options.primary ? 'primary' : 'danger'}" id="confirm-action">${icon(options.icon || 'trash-2')}${esc(options.label || '确认移除')}</button>`);
  $('#confirm-action').addEventListener('click', async event => { const btn = event.currentTarget; btn.disabled = true; modalBusy = true; lockEditing(true); try { await action(); $('#modal').close(); } catch (error) { modalError(error); btn.disabled = false; } finally { modalBusy = false; lockEditing(false); } });
}
async function importAssetDialog(options = {}) {
  await saveProject();
  showModal(options.capability === 'model3d' ? '导入 3D 渲染' : '本地上传', `<form id="asset-form"><div class="fields">${field('素材类型', 'kind', 'auto', { select: [['auto', '自动识别'], ...Object.entries(types).filter(([id]) => id !== 'model3d')] })}${field('关联镜头', 'shotId', '', { select: [['', '项目公共素材'], ...state.project.shots.map((s, i) => [s.id, `${String(i + 1).padStart(2, '0')} · ${s.scene || s.id}`])] })}<div class="field full"><label for="asset-files">本地文件 · 单个不超过 150 MB</label><input id="asset-files" name="files" type="file" multiple required accept=".png,.jpg,.jpeg,.webp,.mp4,.webm,.wav,.mp3,.ogg"></div></div><div id="upload-progress" class="gap-top small-text muted" role="status" aria-live="polite"></div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="asset-form">${icon('upload')}上传</button>`);
  const extensions = { png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', mp4: 'video', webm: 'video', wav: 'audio', mp3: 'audio', ogg: 'audio' };
  const fileKind = file => extensions[file.name.split('.').pop().toLowerCase()];
  $('#asset-form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.target; const data = new FormData(form); const files = $('#asset-files').files;
    const submit = $('button[form="asset-form"]'); submit.disabled = true; const imported = new Set();
    const destination = state.project.id; modalBusy = true; lockEditing(true);
    try {
      if (!files.length) throw new Error('请选择本地文件。');
      if ([...files].some(f => f.size > 150 * 1024 * 1024)) throw new Error('单个文件不能超过 150 MB。');
      for (const file of files) {
        if (!fileKind(file)) throw new Error(`不支持的文件格式：${file.name}。支持 PNG / JPEG / WebP、MP4 / WebM、WAV / MP3 / OGG。`);
        if (data.get('kind') !== 'auto' && fileKind(file) !== data.get('kind')) throw new Error(`${file.name} 与所选素材类型不符，请选择自动识别或对应类型。`);
      }
      for (const [index, file] of [...files].entries()) {
        $('#upload-progress').textContent = `正在上传 ${index + 1} / ${files.length}：${file.name}`;
        const query = new URLSearchParams({ name: file.name, kind: fileKind(file), shotId: data.get('shotId') });
        if (options.capability) query.set('capability', options.capability);
        state.project = await api(`/api/projects/${destination}/assets?${query}`, { method: 'POST', raw: true, body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } }); imported.add(file);
      }
      state.dirty = false; state.assetTab = fileKind(files[0]); $('#modal').close(); render(); toast(`${files.length} 个素材已上传`);
    } catch (error) {
      if (imported.size) { const transfer = new DataTransfer(); for (const file of files) if (!imported.has(file)) transfer.items.add(file); $('#asset-files').files = transfer.files; }
      modalError(error);
    } finally { modalBusy = false; lockEditing(false); submit.disabled = false; }
  });
}
function fillPrompts() {
  const p = state.project; let count = 0;
  for (const shot of p.shots) {
    const base = [p.brief.style, shot.scene, shot.visual].filter(Boolean).join('。');
    if (!base) continue;
    if (!shot.imagePrompt) { shot.imagePrompt = `${base}。画幅 ${p.brief.aspectRatio}。保持人物、服装、道具与相邻镜头一致，不加入文字或水印。`; count++; }
    if (!shot.videoPrompt) { shot.videoPrompt = [base, `时长 ${shot.duration} 秒`, shot.action && `主体动作：${shot.action}`, shot.camera && `景别与运镜：${shot.camera}`, `画幅 ${p.brief.aspectRatio}，主体身份与画面细节保持稳定`].filter(Boolean).join('。'); count++; }
    if (!shot.soundPrompt) { shot.soundPrompt = [shot.scene, shot.action, shot.narration && `对白参考：${shot.narration}`, '匹配画面节奏，音效不过度遮盖对白'].filter(Boolean).join('。'); count++; }
  }
  markChanged('shots'); render(); toast(`已补齐 ${count} 条空白提示词`);
}
async function exportPackage(buttonEl) {
  await saveProject(); buttonEl.disabled = true;
  try {
    const result = await api(projectUrl('/export'), { method: 'POST', body: {} });
    $('#export-result').innerHTML = `<div class="notice green">素材包已生成</div><div class="actions"><a href="${esc(result.zipUrl)}" download>下载 ZIP 素材包</a></div><p class="path gap-top">${esc(result.folder)}</p><details><summary class="small-text">导出文件</summary><ul class="export-list">${result.files.map(file => `<li>${icon('file')}<a href="${esc(file.url)}" download>${esc(file.name)}</a></li>`).join('')}</ul></details>`; icons(); toast('素材包已导出');
  } finally { buttonEl.disabled = false; }
}

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-action]'); if (!el || el.disabled) return;
  if (actionBusy) return;
  actionBusy = true;
  const action = el.dataset.action;
  try {
    if (action === 'close-modal') { if (modalBusy) return; $('#modal').close(); }
    else if (action.startsWith('dashboard-')) await dashboard.handle(action, el);
    else if (action.startsWith('workbench-')) await controls.handle(action, el);
    else if (action.startsWith('skills-')) await skills.handle(action, el);
    else if (action === 'new-project') newProjectDialog();
    else if (action === 'open-project') await openProject(el.dataset.id);
    else if (action.startsWith('workflow-')) await workflow.handle(action, el);
    else if (action === 'settings') await navigate('settings');
    else if (action === 'view') await navigate(el.dataset.view);
    else if (action === 'go-script') await navigate('script');
    else if (action === 'go-export') await navigate('export');
    else if (action === 'save-project') { el.disabled = true; try { await saveProject(true); render(); } finally { el.disabled = false; } }
    else if (action === 'save-config') { el.disabled = true; try { await saveConfig(true); render(); } finally { el.disabled = false; } }
    else if (action === 'generate-script') await generationDialog('script');
    else if (action === 'generate-storyboard') await generationDialog('storyboard');
    else if (action === 'approve-script') await approve('script');
    else if (action === 'approve-storyboard') await approve('storyboard');
    else if (action === 'copy-script-prompt') { await saveProject(); await copy((await api(projectUrl('/prompts'))).script); }
    else if (action === 'copy-generation-prompt') await copy($('[name="prompt"]', $('#modal')).value);
    else if (action === 'add-shot') { const shot = blankShot(`shot-${crypto.randomUUID().slice(0, 8)}`); let number = state.project.shots.length + 1; while (state.project.shots.some(s => s.scene === `镜头${number}`)) number++; shot.scene = `镜头${number}`; state.project.shots.push(shot); markChanged('shots'); render(); }
    else if (action === 'delete-shot') { const index = Number(el.dataset.index); confirmDialog('删除镜头', `删除镜头 ${index + 1} 后，已导入素材会保留为项目公共素材。`, async () => { state.project.shots.splice(index, 1); markChanged('shots'); await saveProject(); render(); }); }
    else if (action === 'shot-up' || action === 'shot-down') { const index = Number(el.dataset.index); const next = index + (action === 'shot-up' ? -1 : 1); if (next >= 0 && next < state.project.shots.length) { [state.project.shots[index], state.project.shots[next]] = [state.project.shots[next], state.project.shots[index]]; markChanged('shots'); render(); } }
    else if (action === 'asset-tab') { await saveProject(); state.assetTab = el.dataset.kind; render(); }
    else if (action === 'import-asset') await importAssetDialog();
    else if (action === 'import-modeling') await importAssetDialog({ capability: 'model3d' });
    else if (action === 'delete-asset') confirmDialog('移除素材', '将从当前项目移除此素材，原始文件不受影响。', async () => { await saveProject(); state.project = await api(projectUrl(`/assets/${el.dataset.id}`), { method: 'DELETE' }); render(); });
    else if (action === 'fill-prompts') fillPrompts();
    else if (action === 'copy-prompt') await copy(state.project.shots[Number(el.dataset.index)][el.dataset.key]);
    else if (action === 'copy-all-prompts') { const key = { image: 'imagePrompt', video: 'videoPrompt', audio: 'soundPrompt' }[state.assetTab]; await copy(state.project.shots.map(s => `${s.id} ${s.scene}\n${s[key]}`).join('\n\n')); }
    else if (action === 'add-profile' || action === 'activate-profile' || action === 'delete-profile' || action.startsWith('pipeline-')) await pipeline.handle(action, el);
    else if (action === 'export-package') await exportPackage(el);
    else if (action === 'reference-video') showModal('镰刀女孩 · 参考视频', `<video src="${esc(state.reference.videoUrl)}" controls class="reference-video" style="width:100%;max-height:60vh" preload="metadata"></video>`);
  } catch (error) { toast(error.message, true); } finally { actionBusy = false; }
});
$('#modal').addEventListener('close', () => { $$('video,audio', $('#modal')).forEach(media => media.pause()); });
$('#modal').addEventListener('cancel', event => { if (modalBusy) event.preventDefault(); });
window.addEventListener('beforeunload', event => { if (state.dirty || state.configDirty) { event.preventDefault(); event.returnValue = ''; } });

const workflow = createWorkflow({ state, $, $$, esc, icon, icons, button, iconButton, field, api, render, showModal, modalError, setDirty, saveProject, toast, lockEditing, setModalBusy: value => { modalBusy = value; } });
const skills = createSkills({ state, $, esc, field, button, iconButton, api, showModal, modalError, render, toast, copy, confirmDialog });
const controls = createWorkbenchControls({ state, $, $$, esc, icon, button, iconButton, field, steps, render, showModal, modalError, toast, copy, markChanged, saveProject, api, navigate, lockEditing, setModalBusy: value => { modalBusy = value; } });
const pipeline = createPipeline({ state, $, $$, esc, icon, icons, button, iconButton, field, api, projectUrl, render, toast, saveProject, saveConfig, setDirty, showModal, modalError, confirmDialog, copy, lockEditing, setModalBusy: value => { modalBusy = value; } });
const dashboard = createDashboard({ state, $, esc, icon, button, iconButton, pipeline, navigate, openProject, render, api, toast, newProjectDialog, setDirty });

try {
  Object.assign(state, await api('/api/bootstrap'));
  await workflow.load();
  await skills.load();
  if (state.projects.length) {
    let selected;
    try { selected = sessionStorage.getItem('workbench-project'); } catch { }
    selectProject(await api(`/api/projects/${state.projects.find(p => p.id === selected)?.id || state.projects[0].id}`));
  }
  await pipeline.refreshJobs();
  render();
} catch (error) {
  $('#app').innerHTML = `<div class="loading"><h1>工作台暂时无法打开</h1><p>${esc(error.message)}</p><button id="retry-load">重新加载</button></div>`;
  $('#retry-load').addEventListener('click', () => location.reload());
}
