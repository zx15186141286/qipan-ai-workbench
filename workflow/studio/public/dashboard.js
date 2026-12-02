import { attachModelPicker } from './model-picker.js';
const sections = {
  home: ['工作台', 'layout-dashboard'], image: ['图片生成', 'image-plus'], video: ['视频生成', 'video'],
  assets: ['素材库', 'folder-open'], modeling: ['建模渲染', 'box'], jobs: ['任务记录', 'history'], workflow: ['工作流编排', 'workflow'],
  edit: ['剪辑合成', 'clapperboard'], settings: ['API 配置', 'plug'], monitor: ['运行监控', 'activity'],
  skills: ['Skill 库', 'blocks'], system: ['系统设置', 'settings'],
};
const labels = { submitting: '正在提交', pending: '生成中', ready: '待采用', imported: '已导入', failed: '失败', uncertain: '待核实' };

export function createDashboard(ctx) {
  const { state, $, esc, icon, button, iconButton, pipeline, navigate, openProject, render, api, toast, newProjectDialog, setDirty } = ctx;
  const emptyDrafts = { home: '', image: '', video: '', mode: 'image' };
  const drafts = () => state.project ? (state.project.creationDrafts ||= { home: '', image: '', video: '', mode: 'image' }) : emptyDrafts;
  const isSection = view => ['home', 'image', 'video', 'jobs', 'monitor', 'system'].includes(view);
  const title = () => sections[state.view]?.[0] || '项目制作';
  const go = (view, label, symbol, cls = 'quiet') => button('view', label, symbol, cls, `data-view="${view}"`);
  const status = job => `<span class="badge ${job.status === 'imported' ? 'green' : ['failed', 'uncertain'].includes(job.status) ? 'red' : 'amber'}">${esc(labels[job.status] || job.status)}</span>`;
  function sidebar() {
    const nav = ids => ids.map(id => button(id === 'settings' ? 'settings' : 'view', sections[id][0], sections[id][1], `workspace-nav-item${state.view === id ? ' active' : ''}${id === 'home' ? ' workbench-home-nav' : ''}`, `data-view="${id}" ${state.view === id ? 'aria-current="page"' : ''}`)).join('');
    return `<aside class="sidebar"><button class="brand brand-home" data-action="view" data-view="home" aria-label="返回工作台"><span class="brand-title">漆盘</span></button><div class="workspace-identity workspace-mark"><img class="workspace-cat" src="/cat-mascot.png" alt="漆盘工作空间"></div><nav class="workspace-nav" aria-label="工作台栏目"><span class="nav-label">创作空间</span>${nav(['home', 'image', 'video', 'assets', 'modeling', 'jobs'])}<span class="nav-label">制作与管理</span>${nav(['workflow', 'edit', 'settings', 'monitor', 'skills', 'system'])}</nav><div class="sidebar-top"><h2>我的项目</h2>${iconButton('new-project', '新建项目', 'plus')}</div><nav class="project-list" aria-label="项目">${state.projects.map(p => `<button class="project-item${state.project?.id === p.id ? ' active' : ''}" data-action="open-project" data-id="${esc(p.id)}">${icon('film')}<span><strong>${esc(p.title)}</strong><small>${new Date(p.updatedAt).toLocaleDateString('zh-CN')}</small></span></button>`).join('') || '<span class="small-text muted">暂无项目</span>'}</nav><div class="sidebar-footer"><span class="folder">${icon('hard-drive')} 本机工作空间</span></div></aside>`;
  }
  function header() {
    const p = state.project;
    return `<header class="page-head"><div class="section-head"><div><div class="eyebrow">${state.view === 'home' ? '创作总览' : '工作台 / ' + title()}</div><h1>${title()}</h1><div class="subline">${['system'].includes(state.view) ? '本地环境与工作空间' : p ? `当前项目 · ${esc(p.title)}` : '尚未选择项目'}</div></div><div class="actions">${state.view !== 'home' ? go('home', '返回工作台', 'arrow-left') : iconButton('dashboard-refresh', '刷新工作台', 'refresh-cw')}${button('new-project', '新建项目', 'plus', 'primary')}</div></div></header>`;
  }
  function empty() {
    return `<div class="empty">${icon('folder-plus')}<h3>选择一个创作项目</h3>${state.projects.length ? `<div class="project-choices">${state.projects.map(p => button('open-project', esc(p.title), 'folder-open', '', `data-id="${esc(p.id)}"`)).join('')}</div>` : button('new-project', '新建视频项目', 'plus', 'primary')}</div>`;
  }
  function metrics() {
    const jobs = pipeline.getJobs();
    const active = jobs.filter(j => ['pending', 'submitting'].includes(j.status)).length;
    const values = [
      ['本地项目', state.projects.length, '全部项目', 'folders', 'coral', 'projects'],
      ['项目素材', state.project?.assets.length || 0, '当前项目', 'images', 'teal', 'assets'],
      ['生成任务', jobs.length, `${active} 个进行中 · 当前项目`, 'list-checks', 'violet', 'jobs'],
      ['接口配置', state.config.profiles.length, '已保存 · 连通性未检测', 'plug-zap', 'gold', 'settings'],
    ];
    return `<div class="metric-grid">${values.map(([label, value, detail, symbol, color, target]) => `<button type="button" class="metric ${color}" data-action="${target === 'projects' ? 'dashboard-projects' : 'view'}" data-view="${target === 'projects' ? 'home' : target}" aria-label="${label}，${value}，查看${label}"><span class="metric-label">${label}<span class="metric-icon">${icon(symbol)}</span></span><strong>${value}</strong><small>${detail}</small></button>`).join('')}</div>`;
  }
  function composer(kind) {
    return `<section class="creation-section"><div class="section-head"><h2>${state.view === 'home' ? '开始创作' : kind === 'image' ? '图片创作' : '视频创作'}</h2><span class="badge">${kind === 'image' ? 'IMAGE' : 'VIDEO'}</span></div><div class="creation-composer">${state.view === 'home' ? `<div class="composer-modes" role="group" aria-label="创作类型">${['image', 'video'].map(k => `<label><input type="radio" name="dashboard-kind" value="${k}" ${k === kind ? 'checked' : ''}>${icon(k === 'image' ? 'image' : 'video')}${k === 'image' ? '图片' : '视频'}</label>`).join('')}</div>` : ''}<label class="sr-only" for="creation-prompt">创作提示词</label><textarea id="creation-prompt" placeholder="描述想要创作的画面、人物和场景…">${esc(drafts()[state.view] || '')}</textarea><div class="composer-footer"><div class="actions">${button('dashboard-generate', '参考图片', 'image-plus', 'quiet', `data-kind="${kind}" data-reference="true"`)}${button('dashboard-generate', '选择 Skill', 'blocks', 'quiet', `data-kind="${kind}" data-skill="true"`)}</div>${button('dashboard-generate', '开始创作', 'arrow-up-right', 'primary', `data-kind="${kind}"`)}</div></div><div class="composer-context">${icon('folder-open')}<label for="creation-project">项目</label><select id="creation-project" aria-label="创作项目">${state.projects.length ? state.projects.map(p => `<option value="${esc(p.id)}" ${state.project?.id === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('') : '<option value="">尚无项目</option>'}</select>${state.project ? go(state.lastProjectView, '继续编辑', 'arrow-right') : button('new-project', '新建项目', 'plus', 'quiet')}</div></section>`;
  }
  function connections() {
    const profiles = state.config.profiles;
    return `<section class="connections-section"><div class="section-head"><h2>服务连接</h2>${go('settings', '管理', 'arrow-up-right')}</div><div class="connection-summary"><strong>${profiles.length}</strong><span>已保存配置<br><small class="muted">连通性尚未检测</small></span></div>${profiles.slice(0, 4).map(p => `<div class="connection-row"><span class="service-icon">${icon(p.capability === 'image' ? 'image' : p.capability === 'text' ? 'file-text' : 'plug')}</span><div><strong>${esc(p.name)}</strong><small>${esc(p.model || p.protocol || '未设置模型')}</small></div><span class="badge">已配置</span></div>`).join('') || '<p class="muted small-text">暂无接口配置</p>'}</section>`;
  }
  function recent() {
    const jobs = [...pipeline.getJobs()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 4);
    return `<section class="recent-section"><div class="section-head"><h2>最近任务</h2>${go('jobs', '全部任务', 'arrow-right')}</div>${jobs.map(j => `<div class="recent-row">${icon(j.capability === 'image' ? 'image' : 'video')}<div><strong>${esc(j.title || j.profileName || j.capability)}</strong><small>${esc(new Date(j.createdAt).toLocaleString('zh-CN'))}</small></div>${status(j)}</div>`).join('') || '<div class="dashboard-empty">' + icon('list-checks') + '<span>当前项目暂无生成任务</span></div>'}</section>`;
  }
  function capabilities() {
    return `<section class="capabilities-section"><div class="section-head"><h2>制作能力</h2>${go('skills', 'Skill 库', 'arrow-right')}</div>${[['skills', 'blocks', 'Skill 协作', `${state.skillLibrary?.skills.length || 0} 个技能 · 分类管理`], ['workflow', 'workflow', '制作工作流', '阶段审核与素材关联'], ['edit', 'clapperboard', '本地剪辑合成', '镜头序列 · 字幕 · 音轨']].map(([view, symbol, label, detail]) => `<button class="capability-link" data-action="view" data-view="${view}">${icon(symbol)}<span><strong>${label}</strong><small>${detail}</small></span>${icon('chevron-right')}</button>`).join('')}</section>`;
  }
  function gallery(kind) {
    const assets = state.project?.assets.filter(a => a.kind === kind).slice(-6).reverse() || [];
    return `<section class="creation-gallery"><div class="section-head"><h2>项目${kind === 'image' ? '图片' : '视频'}</h2>${go('assets', '素材库', 'arrow-right')}</div>${assets.length ? `<div class="asset-grid">${assets.map(a => `<article class="asset-item"><div class="asset-media">${kind === 'image' ? `<button type="button" class="asset-image-button" data-action="workbench-preview-asset" data-id="${esc(a.id)}" aria-label="预览 ${esc(a.name)}"><img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy"></button>` : `<video src="${esc(a.url)}" controls preload="metadata"></video>`}</div><div class="asset-info"><strong>${esc(a.name)}</strong><div class="actions">${iconButton('workbench-preview-asset', '预览素材', 'maximize-2', `data-id="${esc(a.id)}"`)}${kind === 'image' ? iconButton('pipeline-edit-image', '继续修改', 'image-plus', `data-id="${esc(a.id)}"`) : ''}<a class="download-button" href="${esc(a.url)}" download="${esc(a.name)}" title="下载素材" aria-label="下载素材">${icon('download')}</a></div></div></article>`).join('')}</div>` : '<div class="dashboard-empty">' + icon(kind === 'image' ? 'images' : 'film') + '<span>暂无' + (kind === 'image' ? '图片' : '视频') + '素材</span></div>'}</section>`;
  }
  function view() {
    if (state.view === 'home') return `<div class="dashboard">${metrics()}<div class="overview-grid">${composer(drafts().mode)}${connections()}${recent()}${capabilities()}</div><section class="project-overview"><div class="section-head"><h2>创作项目</h2>${button('new-project', '新建项目', 'plus', 'quiet')}</div>${state.projects.map(p => `<div class="dashboard-project-row"><div><strong>${esc(p.title)}</strong><small class="muted">${new Date(p.updatedAt).toLocaleDateString('zh-CN')}</small></div>${button('open-project', '打开项目', 'folder-open', 'quiet', `data-id="${esc(p.id)}"`)}</div>`).join('') || '<p class="muted small-text">暂无项目</p>'}${state.project ? `<nav class="dashboard-stages" aria-label="项目制作">${[['brief', '项目简报', 'clipboard-list'], ['script', '脚本', 'file-text'], ['shots', '分镜', 'layout-list'], ['assets', '提示词与素材', 'images'], ['workflow', '制作工作流', 'workflow'], ['edit', '剪辑合成', 'clapperboard'], ['export', '审核导出', 'package']].map(([id, name, symbol]) => go(id, name, symbol)).join('')}</nav>` : ''}</section></div>`;
    if (['image', 'video'].includes(state.view)) return composer(state.view) + (state.project ? gallery(state.view) : empty());
    if (state.view === 'jobs') return state.project ? `<section id="generation-jobs">${pipeline.jobsView()}</section>` : empty();
    if (state.view === 'monitor') return `${metrics()}<div class="overview-grid">${state.project ? `<section id="generation-jobs">${pipeline.jobsView()}</section>` : empty()}${connections()}</div>`;
    return `<section class="system-section"><h2>工作空间</h2><dl class="facts"><div><dt>工作空间</dt><dd>漆盘</dd></div><div><dt>服务地址</dt><dd>${esc(location.origin)}</dd></div><div><dt>项目数量</dt><dd>${state.projects.length}</dd></div><div><dt>Skill 数量</dt><dd>${state.skillLibrary?.skills.length || 0}</dd></div><div><dt>媒体生成</dt><dd>手动提交</dd></div><div><dt>导出格式</dt><dd>通用素材包 / MP4</dd></div></dl><div class="actions gap-top">${go('settings', 'API 配置', 'plug')}${go('skills', '管理 Skill', 'blocks')}${button('dashboard-refresh', '刷新本地数据', 'refresh-cw')}</div></section>`;
  }
  function bind() {
    if (state.view === 'home') {
      const shortcuts = $('.dashboard > .metric-grid');
      const header = $('.page-head');
      if (shortcuts && header) {
        header.classList.add('has-shortcuts');
        shortcuts.setAttribute('role', 'navigation');
        shortcuts.setAttribute('aria-label', '工作台快捷入口');
        header.append(shortcuts);
      }
      const heroComposer = $('.dashboard .creation-section');
      if (heroComposer && header) {
        header.classList.add('has-composer');
        heroComposer.setAttribute('aria-label', '快速开始创作');
        header.append(heroComposer);
      }
    }
    const composer = $('.creation-section');
    if (composer) {
      const kind = state.view === 'home' ? drafts().mode : state.view;
      const actions = composer.querySelector('.composer-footer .actions');
      actions.insertAdjacentHTML('beforeend', `${kind === 'video' ? button('dashboard-generate', '参考视频', 'video', 'quiet', 'data-kind="video" data-reference-video="true"') : ''}${button('dashboard-generate', '素材库', 'folder-open', 'quiet', `data-kind="${kind}" data-reference-library="true"`)}`);
      const host = document.createElement('div'); host.id = 'creation-model-picker';
      composer.querySelector('.composer-context').before(host);
      attachModelPicker({ host, state, capability: state.view === 'home' ? drafts().mode : state.view, esc, icon, setDirty });
    }
    $('#creation-prompt')?.addEventListener('input', event => { drafts()[state.view] = event.target.value; if (state.project) setDirty(); });
    document.querySelectorAll('[name="dashboard-kind"]').forEach(input => input.addEventListener('change', () => { drafts().mode = input.value; if (state.project) setDirty(); render(); }));
    $('#creation-project')?.addEventListener('change', async event => {
      const previous = state.project?.id || ''; const view = state.view;
      try { await openProject(event.target.value); await navigate(view); } catch (error) { event.target.value = previous; toast(error.message, true); }
    });
  }
  async function handle(action, el) {
    if (action === 'dashboard-projects') {
      await navigate('home');
      const projects = $('.project-overview');
      if (projects) {
        projects.tabIndex = -1;
        projects.focus({ preventScroll: true });
        projects.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
      return;
    }
    if (action === 'dashboard-refresh') {
      const data = await api('/api/bootstrap'); state.projects = data.projects;
      await pipeline.refreshJobs(); render(); toast('工作台数据已刷新');
    }
    if (action === 'dashboard-generate') {
      if (!state.project) { newProjectDialog(); return; }
      const invalidModel = $('#creation-model-picker input:invalid');
      if (invalidModel) { invalidModel.reportValidity(); return; }
      const prompt = drafts()[state.view] || '';
      await pipeline.handle('pipeline-generate', { dataset: { capability: el.dataset.kind } });
      const input = $('#visual-generation-form [name="prompt"]');
      if (input && prompt) { input.value = prompt; input.dispatchEvent(new Event('input', { bubbles: true })); }
      if (el.dataset.reference) $('[data-reference-kind="image"] [data-reference-upload]')?.focus();
      if (el.dataset.referenceVideo) $('[data-reference-kind="video"] [data-reference-upload]')?.focus();
      if (el.dataset.referenceLibrary) $('[data-reference-kind="image"] [data-reference-library]')?.click();
      if (el.dataset.skill) $('#choose-generation-skill')?.click();
    }
  }
  return { sidebar, header, view, empty, isSection, title, bind, handle };
}
