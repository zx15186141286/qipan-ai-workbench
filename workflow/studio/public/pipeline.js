import { visualGeneration } from './visual-generation.js';
import { createOfficialModels } from './official-models.js';
import { klingModels } from './kling-models.js';
import { mcpModels } from './mcp-models.js';
import { attachModelPicker } from './model-picker.js';
import { createAssemblyPanel } from './assembly-panel.js';
import { taskFeedback } from './task-feedback.js';
import { attachEstimate, editPricing } from './cost-ui.js';
const stages = { image: ['图片', 'image'], video: ['视频', 'video'], action: ['打斗视频', 'swords'], effects: ['特效视频', 'wand-sparkles'], music: ['BGM', 'music'], sfx: ['音效', 'audio-lines'], voice: ['配音', 'mic-2'], transcription: ['语音转写', 'captions'], text: ['文本 · 可选', 'file-text'] };
const jobLabels = { awaiting_approval: '待确认积分', submitting: '正在提交', pending: '生成中', ready: '待采用', imported: '已导入', failed: '失败', uncertain: '结果待核实' };
const renderLabels = { queued: '排队中', rendering: '合成中', done: '已完成', failed: '合成失败' };
const asJson = value => typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);

export function createPipeline(ctx) {
  const assemblyPanel = createAssemblyPanel(ctx);
  const officialModels = createOfficialModels(ctx);
  const { state, $, $$, esc, icon, icons, button, iconButton, field, api, projectUrl, render, toast, saveProject, saveConfig, showModal, modalError, confirmDialog, lockEditing, setModalBusy } = ctx;
  let settingsTab = 'image';
  let jobs = [];
  let renderJob = null;
  let renderOptions = { subtitles: true, bgmVolume: 0.22, sfxVolume: 0.8, voiceVolume: 1, fit: 'contain' };
  let pollTimer;
  let jobsRequest = 0;
  let jobsTimer;
  const lastPoll = new Map();
  const asyncHeaders = { Prefer: 'respond-async' };
  let renderRequest = 0;
  let contextProjectId;
  const projectRenderOptions = new Map();
  const profilesFor = capability => state.config.profiles.filter(p => (p.capability || 'text') === capability);
  const currentId = capability => state.config.activeProfiles?.[capability] || (capability === 'text' ? state.config.activeProfileId : '') || profilesFor(capability)[0]?.id || '';

  function newProfile(capability) {
    return { id: `api-${crypto.randomUUID()}`, capability, name: `${stages[capability][0]}接口`, endpoint: '', model: '', protocol: capability === 'text' ? 'chat-completions' : capability === 'transcription' ? 'transcription-json' : 'media-json', authHeader: 'Authorization', authPrefix: 'Bearer ', requestTemplate: capability === 'text' ? { model: '{{model}}', messages: [{ role: 'user', content: '{{prompt}}' }], stream: false } : { model: '{{model}}', prompt: '{{prompt}}' }, responsePath: 'choices.0.message.content', resultType: 'url', resultPath: capability === 'transcription' ? 'words' : 'data.0.url', async: false, jobIdPath: 'id', statusPath: 'status', successValues: ['succeeded', 'completed', 'success'], failureValues: ['failed', 'error', 'cancelled'], pollEndpoint: '', pollMethod: 'GET', pollTemplate: {}, downloadAuth: false };
  }

  function settingsView() { return officialModels.view() + profilesView(); }
  function profilesView() {
    const profiles = profilesFor(settingsTab);
    return `<section class="settings"><div class="tabs capability-tabs" role="tablist" aria-label="接口环节">${Object.entries(stages).map(([id, [label, symbol]]) => `<button role="tab" aria-selected="${settingsTab === id}" class="${settingsTab === id ? 'active' : ''}" data-action="pipeline-tab" data-capability="${id}">${icon(symbol)}${label}<span class="badge">${profilesFor(id).length}</span></button>`).join('')}</div><div class="section-head"><h2>${stages[settingsTab][0]}接口</h2>${button('add-profile', '新增配置', 'plus')}</div>${profiles.length ? profiles.map(p => profileView(p, state.config.profiles.indexOf(p))).join('') : `<div class="empty">${icon(stages[settingsTab][1])}<h3>暂无${stages[settingsTab][0]}接口</h3>${button('add-profile', '新增配置', 'plus', 'primary')}</div>`}<div class="toolbar-sticky row between"><span class="small-text muted">本机配置 · 密钥不进入素材包</span>${button('save-config', '保存配置', 'save', 'primary')}</div></section>`;
  }

  function profileView(p, index) {
    const f = (label, key, value = p[key], options = {}) => field(label, key, value, { scope: 'profile', index, id: `profile-${index}-${key}`, ...options });
    const check = (key, label) => `<label class="row small-text"><input type="checkbox" data-profile="${key}" ${p[key] ? 'checked' : ''}>${label}</label>`;
    const capability = p.capability || 'text';
    const isText = capability === 'text';
    const connector = ['hailuo-mcp', 'vidu-mcp', 'kling-local'].includes(p.protocol);
    const isMember = p.protocol === 'jimeng-member';
    const isMcp = p.protocol === 'jimeng-mcp' || isMember || connector;
    if (p.mcpAdapter === 'native' && connector) {
      return `<article class="profile" data-profile-index="${index}"><div class="profile-head">${icon(stages[capability][1])}<strong>${esc(p.name)}</strong>${currentId(capability) === p.id ? '<span class="badge green">当前使用</span>' : button('activate-profile', '设为当前', 'check', 'small', `data-index="${index}"`)}${iconButton('delete-profile', '删除接口配置', 'trash-2', `data-index="${index}"`)}</div><div class="profile-body"><div class="fields">${f('配置名称', 'name')}${f('默认模型', 'model', p.model, capability === 'voice' ? {} : { select: mcpModels(p).map(m => [m.id, m.name]) })}${f('MCP 配置文件', 'mcpConfig', p.mcpConfig, { full: true })}${capability === 'voice' ? f('音色 ID', 'voiceId', p.voiceId) : ''}${p.protocol === 'vidu-mcp' ? f('计费模式', 'scheduleMode', p.scheduleMode || '', { select: [['', '按账号默认权益'], ['normal', '积分'], ['claw_pass', '通行证'], ['nopeak', '闲时']] }) : ''}${f('服务地址覆盖 · 可选', 'endpoint', p.endpoint || '', { full: true, type: 'url' })}${f(p.hasKey ? 'API 密钥 · 已保存' : 'API 密钥 · 使用本机 MCP 配置', 'apiKey', '', { type: 'password' })}</div><div class="row gap-top">${check('clearKey', '清除工作台保存的密钥')}${button('pipeline-mcp-check', '检查连接', 'plug-zap', '', `data-index="${index}"`)}<span class="small-text" data-connection="${esc(p.id)}"></span></div></div></article>`;
    }
    if (p.protocol === 'openai-images') {
      return `<article class="profile" data-profile-index="${index}"><div class="profile-head">${icon('image')}<strong>${esc(p.name)}</strong>${currentId(capability) === p.id ? '<span class="badge green">当前使用</span>' : button('activate-profile', '设为当前', 'check', 'small', `data-index="${index}"`)}${iconButton('delete-profile', '删除接口配置', 'trash-2', `data-index="${index}"`)}</div><div class="profile-body"><div class="fields">${f('配置名称', 'name')}${f('请求协议', 'protocol', p.protocol, { select: [['openai-images', 'GPT 图片 · 文生图 / 参考图'], ['media-json', 'JSON 响应']] })}${f('图片生成接口地址', 'endpoint', p.endpoint, { type: 'url', full: true })}${f('默认模型', 'model')}${f('图片尺寸', 'imageSize', p.imageSize || 'auto', { select: [['auto', '自动'], ['1024x1024', '1024 × 1024 · 方形'], ['1536x1024', '1536 × 1024 · 横版'], ['1024x1536', '1024 × 1536 · 竖版'], ['2048x1152', '2K · 16:9'], ['1152x2048', '2K · 9:16'], ['3840x2160', '4K · 3840 × 2160 · 16:9'], ['2160x3840', '4K · 2160 × 3840 · 9:16']] })}${f('图片质量', 'imageQuality', p.imageQuality || 'high', { select: [['high', '高'], ['medium', '中'], ['low', '低'], ['auto', '自动']] })}${f('可选模型 · 每行一个模型 ID', 'models', (p.models || []).join('\n'), { textarea: true, full: true, rows: 3 })}${f(p.hasKey ? 'API Key · 已保存' : 'API Key', 'apiKey', p.apiKey || '', { type: 'password', placeholder: p.hasKey ? '留空保留已保存的密钥' : '' })}</div><div class="row gap-top">${check('clearKey', '清除工作台保存的密钥')}</div></div></article>`;
    }
    if (p.protocol === 'kling-api') {
      return `<article class="profile" data-profile-index="${index}"><div class="profile-head">${icon('video')}<strong>${esc(p.name)}</strong>${currentId(capability) === p.id ? '<span class="badge green">当前使用</span>' : button('activate-profile', '设为当前', 'check', 'small', `data-index="${index}"`)}${iconButton('delete-profile', '删除接口配置', 'trash-2', `data-index="${index}"`)}</div><div class="profile-body"><div class="fields">${f('配置名称', 'name')}${f('请求协议', 'protocol', p.protocol, { select: [['kling-api', '可灵官方 API · API Key'], ['media-json', 'JSON 响应'], ['kling-local', '可灵旧版 · AK / SK']] })}${f('服务区域', 'endpoint', p.endpoint, { select: [['https://api-beijing.klingai.com', '中国区'], ['https://api-singapore.klingai.com', '新加坡']] })}${f('默认模型', 'model', p.model, { select: klingModels.map(m => [m.id, m.name]) })}${f(p.hasKey ? 'API Key · 已保存' : 'API Key · 未填写', 'apiKey', '', { type: 'password', full: true, placeholder: p.hasKey ? '留空保留已保存的密钥' : 'api-key-kling-...' })}</div><div class="row gap-top">${check('clearKey', '清除工作台保存的密钥')}${button('pipeline-mcp-check', '检查连接', 'plug-zap', '', `data-index="${index}"`)}<span class="small-text" data-connection="${esc(p.id)}"></span></div></div></article>`;
    }
    const protocols = capability === 'transcription' ? [['transcription-json', 'JSON 时间戳响应'], ['elevenlabs', 'ElevenLabs SDK']] : isText ? [['chat-completions', 'Chat Completions 兼容'], ['custom-json', '自定义 JSON']] : [['media-json', 'JSON 响应'], ['hailuo-mcp', '海螺 MCP'], ['vidu-mcp', 'Vidu MCP'], ['kling-local', '可灵本地配置 · 分步任务'], ['media-binary', '直接返回媒体文件'], ...(['video', 'action', 'effects'].includes(capability) ? [['kling-api', '可灵官方 API · API Key']] : []), ...(capability === 'voice' ? [['elevenlabs', 'ElevenLabs SDK']] : []), ...(capability === 'image' ? [['jimeng-mcp', '方舟图片 · 本地 MCP'], ['openai-images', 'GPT 图片 · 文生图 / 参考图']] : []), ...(capability === 'video' ? [['jimeng-member', '即梦官网账号 · 官方 CLI / MCP']] : [])];
    return `<article class="profile" data-profile-index="${index}"><div class="profile-head">${icon(stages[capability][1])}<strong>${esc(p.name)}</strong>${currentId(capability) === p.id ? '<span class="badge green">当前使用</span>' : button('activate-profile', '设为当前', 'check', 'small', `data-index="${index}"`)}${iconButton('delete-profile', '删除接口配置', 'trash-2', `data-index="${index}"`)}</div><div class="profile-body"><div class="fields">${f('配置名称', 'name')}${f('请求协议', 'protocol', p.protocol, { select: protocols })}${connector ? f('MCP 配置文件绝对路径', 'mcpConfig', p.mcpConfig || '', { full: true }) + f('服务地址覆盖 · 可选', 'endpoint', p.endpoint || '', { full: true, type: 'url' }) : isMcp ? f('MCP 服务脚本绝对路径', 'mcpScript', p.mcpScript || '', { full: true, placeholder: 'E:\\MCP\\即梦MCP\\server.js' }) + (isMember ? f('即梦登录配置', 'cliProfile', p.cliProfile || 'default') : f('API 基础地址覆盖 · 可选', 'endpoint', p.endpoint, { full: true, type: 'url' })) : f('完整请求地址（含接口路径）', 'endpoint', p.endpoint, { full: true, type: 'url' })}${f(isMcp ? '模型覆盖 · 可选' : '模型名称', 'model')}${f('可选模型 · 每行一个模型 ID', 'models', (p.models || []).join('\n'), { textarea: true, full: true, rows: 3 })}${p.protocol === 'elevenlabs' && capability === 'voice' ? f('音色 ID', 'voiceId') : ''}${isMember ? '' : f(`API 密钥${p.hasKey ? ' · 已保存' : isMcp ? ' · 留空使用 MCP 配置' : ''}`, 'apiKey', p.apiKey || '', { type: 'password', placeholder: p.hasKey ? '留空保留已保存的密钥' : '' })}</div><div class="row gap-top">${check('clearKey', '清除工作台保存的密钥')}${isMcp ? button('pipeline-mcp-check', '检查连接', 'plug-zap', '', `data-index="${index}"`) : ''}<span class="small-text" data-connection="${esc(p.id)}"></span></div>${connector ? connectorFields(p, f, check) : isMcp || p.protocol === 'elevenlabs' ? '' : `<details ${!isText || p.protocol === 'custom-json' ? 'open' : ''}><summary>请求与响应设置</summary><div class="fields">${f('鉴权请求头', 'authHeader', p.authHeader || 'Authorization')}${f('鉴权前缀', 'authPrefix', p.authPrefix ?? 'Bearer ')}${f('请求 JSON', 'requestTemplate', asJson(p.requestTemplate), { textarea: true, full: true, rows: 6 })}${isText ? f('响应文本字段路径', 'responsePath', p.responsePath, { full: true }) : p.protocol === 'transcription-json' ? f('时间戳数组路径', 'resultPath', p.resultPath || 'words') : p.protocol === 'media-json' ? `${f('结果格式', 'resultType', p.resultType || 'url', { select: [['url', '下载 URL'], ['base64', 'Base64']] })}${f('媒体结果字段路径', 'resultPath', p.resultPath ?? 'data.0.url')}<div class="field full row">${check('async', '异步任务')}${check('downloadAuth', '同源素材下载使用鉴权')}</div>${p.async ? `${f('提交响应的任务编号路径', 'jobIdPath', p.jobIdPath || 'id')}${f('查询响应的状态字段路径', 'statusPath', p.statusPath || 'status')}${f('查询地址', 'pollEndpoint', p.pollEndpoint || '', { full: true, placeholder: '完整地址，任务编号位置填 {{jobId}}' })}${f('查询方法', 'pollMethod', p.pollMethod || 'GET', { select: ['GET', 'POST'] })}${f('成功状态值 · 逗号分隔', 'successValues', (p.successValues || []).join(','))}${f('失败状态值 · 逗号分隔', 'failureValues', (p.failureValues || []).join(','))}${p.pollMethod === 'POST' ? f('查询 JSON', 'pollTemplate', asJson(p.pollTemplate), { textarea: true, full: true }) : ''}` : ''}` : ''}</div></details>`}</div></article>`;
  }

  function connectorFields(p, f, check) {
    if (p.protocol === 'kling-local') return '';
    return `<div class="fields gap-top">${f('提交工具', 'mcpTool')}${f('查询工具', 'mcpPollTool')}${f('提交参数 JSON', 'requestTemplate', asJson(p.requestTemplate), { textarea: true, full: true })}${f('结果格式', 'resultType', p.resultType || 'url', { select: [['url', '下载 URL'], ['base64', 'Base64'], ...(p.protocol === 'hailuo-mcp' ? [['local-file', '任务目录内文件']] : [])] })}${f('结果字段路径', 'resultPath', p.resultPath || '')}<div class="field full">${check('async', '异步任务')}</div>${p.async ? f('任务编号路径', 'jobIdPath', p.jobIdPath || 'id') + f('状态路径', 'statusPath', p.statusPath || 'status') + f('成功状态值', 'successValues', (p.successValues || []).join(',')) + f('失败状态值', 'failureValues', (p.failureValues || []).join(',')) + f('查询参数 JSON', 'pollTemplate', asJson(p.pollTemplate), { textarea: true, full: true }) : ''}</div>`;
  }

  function bind() {
    $$('[data-profile-index]').forEach(el => {
      const index = Number(el.dataset.profileIndex), profile = state.config.profiles[index];
      if (profile.capability === 'text' || $('[data-action="pipeline-pricing"]', el)) return;
      $('.profile-head', el)?.insertAdjacentHTML('beforeend', button('pipeline-pricing', '计费单价', 'receipt', 'quiet small', `data-index="${index}"`));
    });
    renderBackground();
    officialModels.bind();
    $$('[data-profile]').forEach(el => el.addEventListener('input', () => {
      const p = state.config.profiles[Number(el.closest('[data-profile-index]').dataset.profileIndex)];
      const key = el.dataset.profile;
      p[key] = key === 'models' ? el.value.split(/\r?\n/).map(v => v.trim()).filter(Boolean) : el.type === 'checkbox' ? el.checked : ['successValues', 'failureValues'].includes(key) ? el.value.split(',').map(v => v.trim()).filter(Boolean) : el.value;
      if (key === 'protocol') {
        if (p.protocol === 'openai-images') Object.assign(p, { modelCatalog: '', async: false, requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' }, resultType: 'base64', resultPath: 'data.0.b64_json' });
        if (p.protocol === 'kling-api') Object.assign(p, { endpoint: 'https://api-beijing.klingai.com', model: 'kling-3.0', modelCatalog: '', async: true });
        const defaults = { 'hailuo-mcp': 'E:/MCP/海螺MCP/cordis.patch.yml', 'vidu-mcp': 'E:/MCP/ViduMCP/cordis.patch.yml', 'kling-local': 'E:/MCP/可灵MCP/config.json' };
        if (defaults[p.protocol]) { p.mcpConfig = defaults[p.protocol]; p.async = p.protocol === 'kling-local'; }
        else if (p.protocol !== 'media-json') p.async = false;
        if (p.protocol === 'jimeng-member') { p.mcpScript ||= 'E:/MCP/即梦MCP/server.js'; p.cliProfile ||= 'default'; p.modelCatalog = ''; p.async = true; }
        if (p.protocol === 'elevenlabs') p.authHeader = 'xi-api-key';
      }
      state.configDirty = true;
      if (['async', 'protocol', 'pollMethod'].includes(key)) render();
    }));
    $$('[data-render-option]').forEach(el => el.addEventListener('input', () => {
      const key = el.dataset.renderOption;
      renderOptions[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
      const output = $(`[data-volume="${key}"]`); if (output) output.textContent = `${Math.round(Number(el.value) * 100)}%`;
    }));
    const subtitle = $('[data-render-option="subtitles"]');
    if (subtitle) subtitle.parentElement.lastChild.textContent = '叠加所选字幕';
    $$('.render-options .facts div').forEach(row => {
      if ($('dt', row)?.textContent === '字幕时间') $('dd', row).textContent = '以采用清单为准';
    });
  }

  function generationToolbar(kind) {
    const capabilities = { image: ['image'], video: ['video'], audio: ['voice', 'music', 'sfx', 'transcription'] }[kind];
    return `<div class="generation-toolbar">${capabilities.map(capability => { const selected = profilesFor(capability).find(p => p.id === currentId(capability)); return `<div class="generation-entry">${button('pipeline-generate', `生成${stages[capability][0]}`, stages[capability][1], '', `data-capability="${capability}"`)}<span class="small-text muted">${esc(selected?.name || '尚未配置')}</span></div>`; }).join('')}</div>`;
  }

  function jobsView() {
    return `<div class="section-head"><h3>生成任务</h3>${iconButton('pipeline-refresh-jobs', '刷新任务', 'refresh-cw')}</div>${jobs.length ? `<div class="job-list">${jobs.map(job => `<article class="job-row"><div class="job-detail"><strong>${esc(job.title || stages[job.capability]?.[0] || job.capability)}</strong><span class="small-text muted">${esc(stages[job.capability]?.[0] || job.capability)} · ${esc(state.project.shots.find(s => s.id === job.shotId)?.scene || job.shotId || '项目公共素材')}</span>${progressView(job)}<span class="small-text muted">${esc(job.profileName)} · ${esc(job.model || '默认模型')} · ${esc(new Date(job.createdAt).toLocaleString('zh-CN'))}</span>${job.providerJobId ? `<span class="path">任务编号：${esc(job.providerJobId)}</span>` : ''}${job.error ? `<span class="job-error">${esc(job.error)}</span>` : ''}${job.status === 'uncertain' ? '<span class="job-error">请在服务商后台核实此任务。</span>' : ''}</div><div class="actions"><span class="badge ${job.status === 'imported' ? 'green' : ['failed', 'uncertain'].includes(job.status) ? 'red' : 'amber'}">${jobLabels[job.status] || esc(job.status)}</span>${job.status === 'awaiting_approval' ? button('pipeline-approve-job', `确认生成 · 最多 ${job.member?.credits} 积分`, 'check', 'primary small', `data-id="${esc(job.id)}"`) : ''}${job.status === 'pending' || (job.status === 'uncertain' && job.providerJobId) ? button('pipeline-poll-job', '查询状态', 'refresh-cw', 'small', `data-id="${esc(job.id)}"`) : ''}${(job.status === 'ready' || (job.status === 'imported' && job.capability !== 'transcription' && !state.project.assets.some(asset => asset.id === job.assetId))) ? button('pipeline-import-job', job.status === 'imported' ? '重新采用' : '采用素材', 'download', 'primary small', `data-id="${esc(job.id)}"`) : ''}</div></article>`).join('')}</div>` : '<p class="small-text muted">暂无生成任务</p>'}`;
  }

  async function refreshJobs() {
    clearTimeout(jobsTimer);
    if (!state.project) return;
    const request = ++jobsRequest;
    const projectId = state.project.id;
    const result = await api(`/api/projects/${projectId}/jobs`);
    if (state.project?.id !== projectId || request !== jobsRequest) return;
    const previous = new Map(jobs.map(job => [job.id, job.status]));
    jobs = result.jobs;
    for (const job of jobs) {
      if (previous.get(job.id) && previous.get(job.id) !== job.status && ['ready', 'awaiting_approval', 'failed', 'uncertain'].includes(job.status)) toast(`${job.title || '生成任务'}：${jobLabels[job.status]}`, ['failed', 'uncertain'].includes(job.status));
      if (job.status === 'pending' && job.providerJobId && !job.error && Date.now() - (lastPoll.get(job.id) || 0) > 10000) {
        lastPoll.set(job.id, Date.now());
        void api(`/api/projects/${projectId}/jobs/${job.id}/poll`, { method: 'POST', body: {}, headers: asyncHeaders }).catch(() => {});
      }
    }
    const container = $('#generation-jobs');
    if (container) { container.innerHTML = jobsView(); icons(); }
    renderBackground();
    jobsTimer = setTimeout(() => refreshJobs().catch(() => {
      if (state.project?.id === projectId) jobsTimer = setTimeout(() => refreshJobs().catch(() => {}), 5000);
    }), jobs.some(job => ['submitting', 'pending'].includes(job.status)) ? 2000 : 5000);
    if (jobs.some(job => job.captionChain || job.parentJobId) && !state.dirty && !$('#modal')?.open && !$('#app')?.inert) {
      const local = state.project;
      const revision = local.revision;
      const latest = await api(`/api/projects/${projectId}`);
      if (state.project === local && local.revision === revision && !state.dirty && !$('#modal')?.open && !$('#app')?.inert && latest.revision > revision) { state.project = latest; render(); }
    }
  }

  function progressView(job, background = false) {
    const working = ['submitting', 'pending'].includes(job.status);
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(job.createdAt)) / 1000));
    const elapsed = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
    const phases = { preparing: '准备请求', generating: '等待服务商生成', quoting: '准备草稿与报价', saving: '保存生成结果' };
    const label = job.status === 'pending' && job.error ? '查询失败，等待恢复原任务' : job.status === 'pending' ? '服务商处理中' : job.status === 'submitting' ? phases[job.phase] || '正在提交' : jobLabels[job.status] || job.status;
    return `<div class="generation-progress" data-job-progress="${esc(job.id)}"><div><span>${esc(label)}</span>${working ? `<span class="muted">已用时 ${elapsed}</span>` : ''}</div>${working ? `<progress aria-label="${esc(job.title || '生成任务')} · ${esc(label)}"></progress>` : job.status === 'ready' ? '<progress value="1" max="1" aria-label="生成完成"></progress>' : ''}</div>${background ? '' : taskFeedback(job, { esc, button }) + `<div class="actions">${['failed', 'uncertain'].includes(job.status) && ['image', 'video', 'action', 'effects'].includes(job.capability) ? button('pipeline-retry-job', '切换模型重新生成', 'rotate-ccw', 'quiet small', `data-id="${esc(job.id)}"`) : ''}${iconButton('pipeline-delete-job', working ? '任务处理中，暂不可删除' : '删除任务记录', 'trash-2', `data-id="${esc(job.id)}" ${working ? 'disabled' : ''}`)}</div>`}`;
  }

  function renderBackground() {
    $$('[data-action="pipeline-poll-job"]').forEach(el => {
      const job = jobs.find(j => j.id === el.dataset.id);
      if (job?.recovery?.action === 'query') el.innerHTML = `${icon('refresh-cw')}恢复原任务`;
    });
    $$('[data-action="pipeline-import-job"]').forEach(el => {
      if (jobs.find(j => j.id === el.dataset.id)?.failure?.stage === 'import') el.innerHTML = `${icon('download')}重新下载并采用`;
    });
    const host = $('#background-tasks'); if (!host) return;
    const pending = jobs.filter(job => ['submitting', 'pending'].includes(job.status));
    const attention = jobs.filter(job => ['ready', 'awaiting_approval'].includes(job.status));
    const visible = [...pending, ...attention].slice(0, 3);
    host.hidden = !visible.length;
    host.innerHTML = visible.length ? `<div class="background-tasks-head"><strong>后台任务 · ${pending.length} 个进行中${attention.length ? ` · ${attention.length} 个待处理` : ''}</strong>${button('view', '查看任务', 'list-checks', 'quiet small', 'data-view="jobs"')}</div><div class="background-task-list">${visible.map(job => `<div class="background-task"><strong>${esc(job.title || '生成任务')}</strong>${progressView(job, true)}</div>`).join('')}</div>` : '';
    icons();
  }

  async function generationDialog(capability) {
    if (['image', 'video', 'action', 'effects'].includes(capability)) return visualGeneration({ ...ctx, refreshJobs, getJobs: () => jobs }, capability);
    await saveProject();
    const profiles = profilesFor(capability);
    const shots = state.project.shots;
    const shotOptions = [...(capability === 'music' || !shots.length ? [['', '项目公共素材']] : []), ...shots.map((s, i) => [s.id, `${i + 1} · ${s.scene || s.id}`])];
    const promptFor = shotId => {
      const shot = shots.find(s => s.id === shotId);
      if (capability === 'transcription') return '转写为原文字幕';
      if (capability === 'image' && shot?.firstFramePrompt) return shot.firstFramePrompt;
      return capability === 'music' ? [state.project.brief.idea, state.project.brief.style, `${state.project.brief.duration} 秒背景音乐`].filter(Boolean).join('。') : shot?.[{ image: 'imagePrompt', video: 'videoPrompt', action: 'videoPrompt', effects: 'videoPrompt', sfx: 'soundPrompt', voice: 'narration' }[capability]] || shot?.visual || '';
    };
    const operationId = crypto.randomUUID();
    showModal(`生成${stages[capability][0]}`, `<form id="media-generation-form"><div class="fields">${field('素材标题', 'title', `${stages[capability][0]} · ${new Date().toLocaleString('zh-CN', { hour12: false })}`, { full: true })}${field('API 配置', 'profileId', currentId(capability), { select: profiles.length ? profiles.map(p => [p.id, p.name]) : [['', '尚未配置接口']] })}${field('关联镜头', 'shotId', shotOptions[0]?.[0] || '', { select: shotOptions })}${['image', 'video', 'action', 'effects'].includes(capability) ? field('参考图片 · 可选', 'referenceAssetId', (capability === 'image' ? shots[0]?.subjectAssetId : shots[0]?.firstFrameAssetId) || '', { full: true, select: [['', '无参考图片'], ...state.project.assets.filter(a => a.kind === 'image').map(a => [a.id, a.name])] }) : ''}${capability === 'transcription' ? field('音频', 'audioAssetId', '', { full: true, select: [['', '选择对应镜头音频'], ...state.project.assets.filter(a => a.kind === 'audio' && a.shotId).map(a => [a.id, `${a.shotId} · ${a.name}`])] }) : ''}${field(capability === 'voice' ? '配音文本' : '生成提示词', 'prompt', promptFor(shotOptions[0]?.[0] || ''), { textarea: true, full: true, rows: 7 })}</div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button id="submit-media" type="submit" form="media-generation-form" class="primary" ${profiles.length ? '' : 'disabled'}>${icon('sparkles')}提交生成</button>`);
    $('[name="title"]', $('#modal')).maxLength = 160;
    if (capability === 'voice') {
      const select = $('[name="profileId"]', $('#modal'));
      const host = document.createElement('div'); host.id = 'audio-provider'; host.className = 'field full';
      select.closest('.field').replaceWith(host);
      attachModelPicker({ host, state, capability, esc, icon, setDirty: ctx.setDirty });
      const transcriptionProfiles = profilesFor('transcription');
      const available = transcriptionProfiles.length && shots.length;
      const section = document.createElement('div'); section.className = 'field full';
      section.innerHTML = `<label class="row"><input name="autoTranscribe" type="checkbox" ${available ? '' : 'disabled'}>自动生成字幕 · 额外转写计费</label>${available ? field('字幕转写接口', 'transcriptionProfileId', currentId('transcription'), { select: transcriptionProfiles.map(p => [p.id, `${p.name} · ${p.model || '默认模型'}`]) }) : '<span class="small-text muted">尚未配置语音转写接口或关联镜头</span>'}`;
      $('#media-generation-form .fields').append(section);
      const sttSelect = $('[name="transcriptionProfileId"]', section);
      if (sttSelect) { sttSelect.disabled = true; $('[name="autoTranscribe"]', section).addEventListener('change', event => { sttSelect.disabled = !event.target.checked; }); }
    }
    $('[name="shotId"]', $('#modal')).addEventListener('change', event => { $('[name="prompt"]', $('#modal')).value = promptFor(event.target.value); const shot = shots.find(s => s.id === event.target.value); const ref = $('[name="referenceAssetId"]', $('#modal')); if (ref) ref.value = (capability === 'image' ? shot?.subjectAssetId : shot?.firstFrameAssetId) || ''; });
    $('#media-generation-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.target));
      if (!data.prompt.trim()) { modalError('请填写生成提示词。'); return; }
      const submit = $('#submit-media'); submit.disabled = true; submit.textContent = '正在提交…';
      setModalBusy(true); lockEditing(true);
      try {
        await api(projectUrl('/jobs'), { method: 'POST', body: { ...data, capability, operationId }, headers: asyncHeaders });
        $('#modal').close(); await refreshJobs(); render(); toast('任务已转入后台，可继续创作');
      } catch (error) {
        modalError(error);
        await refreshJobs().catch(() => {});
        const saved = jobs.find(job => job.operationId === operationId);
        if (saved) { $('#modal').close(); render(); toast('任务已记录，请查看任务状态', true); }
      } finally { setModalBusy(false); lockEditing(false); submit.textContent = '提交生成'; submit.disabled = false; icons(); }
    });
    attachEstimate({ form: $('#media-generation-form'), api, projectId: state.project.id, esc, input: () => ({ ...Object.fromEntries(new FormData($('#media-generation-form'))), capability }) });
  }

  function timelineView() {
    return assemblyPanel.view();
  }

  function renderStatusView() {
    if (!renderJob) return '<p class="small-text muted">尚未合成</p>';
    const job = renderJob;
    return `<div class="section-head"><h3>合成任务</h3><span class="badge ${job.status === 'done' ? 'green' : job.status === 'failed' ? 'red' : 'amber'}">${renderLabels[job.status] || esc(job.status)}</span></div>${job.sourceRevision !== state.project.revision ? '<div class="notice">项目已有更新，此任务使用之前保存的素材与分镜。</div>' : ''}${['queued', 'rendering'].includes(job.status) ? `<div class="render-progress"><progress value="${job.progress || 0}" max="1"></progress><span>${Math.round((job.progress || 0) * 100)}%</span></div>` : ''}${job.error ? `<div class="error-banner">${esc(job.error)}</div>` : ''}${job.videoUrl ? `<video class="render-preview" src="${esc(job.videoUrl)}" controls preload="metadata"></video><div class="actions gap-top"><a href="${esc(job.videoUrl)}" download>下载 MP4</a><a href="${esc(job.sourceUrl)}" download>下载 Remotion 源码包</a></div>` : ''}${job.width ? `<p class="small-text muted gap-top">${job.width} × ${job.height} · ${job.fps} fps · ${job.durationSeconds} 秒</p>` : ''}`;
  }

  function editView() {
    const volume = (key, label) => `<div class="field"><label for="render-${key}">${label} <output data-volume="${key}">${Math.round(renderOptions[key] * 100)}%</output></label><input id="render-${key}" data-render-option="${key}" type="range" min="0" max="1" step="0.01" value="${renderOptions[key]}"></div>`;
    return `<section><div class="section-head"><h2>剪辑合成</h2><div class="actions">${iconButton('pipeline-refresh-render', '刷新合成状态', 'refresh-cw')}${button('pipeline-render', '合成 MP4', 'clapperboard', 'primary')}</div></div><div class="edit-layout"><div><h3>合成序列</h3>${timelineView()}</div><aside class="render-options"><h3>输出设置</h3><p class="small-text muted">项目规格：${state.project.production?.width || 1080} × ${state.project.production?.height || 1920} · ${state.project.production?.fps || 24} fps · ${state.project.production?.bitrateMbps || 8} Mbps</p><div class="fields">${volume('bgmVolume', '背景音乐音量')}${volume('sfxVolume', '音效音量')}${volume('voiceVolume', '配音音量')}<div class="field"><label for="render-fit">画面适配</label><select id="render-fit" data-render-option="fit"><option value="contain" ${renderOptions.fit === 'contain' ? 'selected' : ''}>完整画面</option><option value="cover" ${renderOptions.fit === 'cover' ? 'selected' : ''}>裁切填满</option></select></div><div class="field"><label class="row"><input type="checkbox" data-render-option="subtitles" ${renderOptions.subtitles ? 'checked' : ''}>叠加字幕草稿</label></div></div><div class="band gap-top"><dl class="facts"><div><dt>字幕时间</dt><dd>分镜时间</dd></div><div><dt>原视频声音</dt><dd>静音</dd></div><div><dt>转场</dt><dd>直接切换</dd></div></dl></div><div id="render-status" class="band">${renderStatusView()}</div></aside></div></section>`;
  }

  async function refreshRender() {
    clearTimeout(pollTimer);
    if (!state.project) return;
    const request = ++renderRequest;
    const id = state.project.id;
    const result = await api(`/api/projects/${id}/render`);
    if (state.project?.id !== id || request !== renderRequest) return;
    renderJob = result.job;
    const container = $('#render-status');
    if (container) { container.innerHTML = renderStatusView(); icons(); }
    if (state.view === 'edit' && ['queued', 'rendering'].includes(renderJob?.status)) pollTimer = setTimeout(() => refreshRender().catch(error => toast(error.message, true)), 2000);
  }

  async function handle(action, el) {
    if (action === 'pipeline-tab') { settingsTab = el.dataset.capability; render(); }
    else if (action === 'add-profile') { const profile = newProfile(settingsTab); if (settingsTab === 'transcription') profile.requestTemplate = { model: '{{model}}', audio: '{{audio}}' }; state.config.profiles.push(profile); state.config.activeProfiles ||= {}; state.config.activeProfiles[settingsTab] ||= profile.id; if (settingsTab === 'text') state.config.activeProfileId = state.config.activeProfiles.text; state.configDirty = true; render(); }
    else if (action === 'activate-profile') { const profile = state.config.profiles[Number(el.dataset.index)]; state.config.activeProfiles ||= {}; state.config.activeProfiles[profile.capability || 'text'] = profile.id; if (!profile.capability || profile.capability === 'text') state.config.activeProfileId = profile.id; state.configDirty = true; await saveConfig(); render(); }
    else if (action === 'delete-profile') { const profile = state.config.profiles[Number(el.dataset.index)]; confirmDialog('删除接口配置', `移除「${profile.name}」及其工作台密钥？`, async () => { state.config.profiles = state.config.profiles.filter(p => p.id !== profile.id); state.configDirty = true; await saveConfig(); render(); }); }
    else if (action === 'pipeline-mcp-check') {
      const id = state.config.profiles[Number(el.dataset.index)].id;
      await saveConfig(); el.disabled = true;
      try {
        const result = await api(`/api/config/profiles/${id}/check`, { method: 'POST', body: {} });
        if (result.protocol === 'kling-api') {
          showModal('可灵连接检查', '<p class="badge green">API Key 鉴权通过</p><p class="gap-top">任务查询接口连接正常。各模型的生成权限和额度尚未验证。</p>');
          toast('可灵连接正常');
        } else {
          showModal('MCP 工具清单', `<pre>${esc(JSON.stringify(result, null, 2))}</pre>`);
          toast('工具清单已读取');
        }
      } finally { el.disabled = false; render(); }
    }
    else if (action === 'pipeline-generate') await generationDialog(el.dataset.capability);
    else if (action === 'pipeline-pricing') await editPricing(ctx, Number(el.dataset.index));
    else if (action === 'pipeline-edit-image') {
      const projectId = state.project?.id;
      const assetId = el.dataset.id;
      await refreshJobs();
      if (state.project?.id !== projectId) return;
      const asset = state.project.assets.find(a => a.id === assetId && a.kind === 'image');
      if (!asset) { toast('图片已不存在，请刷新素材列表。', true); return; }
      const source = jobs.find(job => job.id === asset.sourceJobId);
      await visualGeneration({ ...ctx, refreshJobs, getJobs: () => jobs }, 'image', null, { asset, selection: source ? { profileId: source.profileId, model: source.model } : undefined });
    }
    else if (action === 'pipeline-retry-job') {
      const job = jobs.find(j => j.id === el.dataset.id);
      if (job && ['failed', 'uncertain'].includes(job.status) && ['image', 'video', 'action', 'effects'].includes(job.capability)) await visualGeneration({ ...ctx, refreshJobs, getJobs: () => jobs }, job.capability, job);
    }
    else if (action === 'pipeline-refresh-jobs') await refreshJobs();
    else if (action === 'pipeline-resume-captions') {
      await saveProject(); lockEditing(true);
      try { const result = await api(projectUrl(`/jobs/${el.dataset.id}/captions`), { method: 'POST', body: {} }); state.project = result.project; await refreshJobs(); render(); }
      finally { lockEditing(false); }
    }
    else if (action === 'pipeline-delete-job') {
      const job = jobs.find(j => j.id === el.dataset.id); if (!job) return;
      const url = projectUrl(`/jobs/${job.id}`);
      const projectId = state.project.id;
      confirmDialog('删除任务记录', `删除「${job.title || job.id}」的任务记录？已导入素材会保留。${job.status === 'uncertain' ? '删除不会取消服务商任务或退还费用。' : ''}`, async () => {
        await api(url, { method: 'DELETE' });
        if (state.project?.id === projectId) { await refreshJobs(); render(); }
        toast('任务记录已删除');
      });
    }
    else if (action === 'pipeline-poll-job') { await api(projectUrl(`/jobs/${el.dataset.id}/poll`), { method: 'POST', body: {}, headers: asyncHeaders }); await refreshJobs(); }
    else if (action === 'pipeline-approve-job') {
      const job = jobs.find(j => j.id === el.dataset.id); if (!job) return;
      const jobUrl = projectUrl(`/jobs/${job.id}/approve`);
      confirmDialog('确认即梦积分消费', `生成 1 条视频，模型 ${job.model}，${job.duration} 秒。本次最多消耗 ${job.member.credits} 积分。${job.model === 'seedance_2.5_draft' ? '样片最长保存 7 天，过期后不可转为正片。' : ''}`, async () => {
        await api(jobUrl, { method: 'POST', body: { creditCeiling: job.member.credits }, headers: asyncHeaders }); await refreshJobs(); render();
      }, { primary: true, icon: 'sparkles', label: '确认积分并生成' });
    }
    else if (action === 'pipeline-import-job') {
      await saveProject(); lockEditing(true);
      try { const result = await api(projectUrl(`/jobs/${el.dataset.id}/import`), { method: 'POST', body: {} }); state.project = result.project; state.dirty = false; await refreshJobs(); render(); toast('生成素材已导入项目'); }
      catch (error) { await refreshJobs().catch(() => {}); throw error; }
      finally { lockEditing(false); }
    }
    else if (action === 'pipeline-open-edit') { await saveProject(); state.view = 'edit'; render(); await refreshRender(); }
    else if (action === 'pipeline-assembly') await assemblyPanel.edit();
    else if (action === 'pipeline-unlock-assembly') {
      await saveProject();
      const p = state.project;
      confirmDialog('解除采用清单', '解除后需重新选择并确认成片素材。已合成的视频不变。', async () => {
        state.project = await api(`/api/projects/${p.id}`, { method: 'PUT', body: { ...p, assembly: null } }); render();
      }, { primary: true, icon: 'unlock', label: '解除清单' });
    }
    else if (action === 'pipeline-refresh-render') await refreshRender();
    else if (action === 'pipeline-render') {
      if (!state.project.assembly) { await assemblyPanel.edit(); return; }
      await saveProject(); lockEditing(true);
      try { const result = await api(projectUrl('/render'), { method: 'POST', body: { ...renderOptions, revision: state.project.revision, requireAssembly: true } }); renderJob = result.job; render(); await refreshRender(); toast('本地合成任务已建立'); }
      finally { lockEditing(false); }
    }
  }

  function resetProject() {
    if (contextProjectId) projectRenderOptions.set(contextProjectId, { ...renderOptions });
    contextProjectId = state.project?.id;
    renderOptions = { ...(projectRenderOptions.get(contextProjectId) || { subtitles: true, bgmVolume: .22, sfxVolume: .8, voiceVolume: 1, fit: 'contain' }) };
    jobs = []; renderJob = null; jobsRequest++; renderRequest++; clearTimeout(pollTimer); clearTimeout(jobsTimer);
    if (state.project) jobsTimer = setTimeout(() => refreshJobs().catch(() => {}), 0);
  }
  return { settingsView, bind, generationToolbar, jobsView, refreshJobs, editView, refreshRender, handle, resetProject, getJobs: () => jobs };
}
