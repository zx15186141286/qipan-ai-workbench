export function createWorkbenchControls(ctx) {
  const { state, $, $$, esc, icon, button, iconButton, field, steps, render, showModal, modalError, toast, copy, markChanged, saveProject, api, navigate, lockEditing, setModalBusy } = ctx;
  let projectId;
  let assetShot = '*';
  let compact = false;

  const go = (view, label, symbol = 'arrow-right', cls = '') => button('view', label, symbol, cls, `data-view="${view}"`);
  const add = (target, html) => target?.insertAdjacentHTML('beforeend', html);
  function enhance() {
    const p = state.project;
    add($('.sidebar-top'), iconButton('workbench-refresh-projects', '刷新项目列表', 'refresh-cw'));
    if (state.view === 'home') { $('.page-head h1').textContent = '工作台'; return; }
    if (['image', 'video', 'jobs', 'monitor', 'system'].includes(state.view)) return;
    if (state.view === 'skills') {
      $('.page-head h1').textContent = 'Skill 库';
      $('.page-head .eyebrow').textContent = '制作资源';
      $('.page-head .subline').textContent = `${state.skillLibrary?.skills.length || 0} 个技能`;
      $('.page-head .actions').innerHTML = go('home', '返回工作台', 'arrow-left');
      return;
    }
    if (state.view === 'settings') {
      $('.page-head').insertAdjacentHTML('afterbegin', `<nav class="return-navigation" aria-label="返回导航">${go('home', '返回工作台', 'arrow-left', 'quiet')}${p ? go(state.lastProjectView, '返回项目编辑', 'corner-up-left', 'quiet') : ''}</nav>`);
      add($('.settings > .toolbar-sticky'), go('home', '保存并返回工作台', 'corner-up-left'));
      return;
    }
    if (!p) return;
    if (projectId !== p.id) { projectId = p.id; assetShot = '*'; compact = false; }
    const index = steps.findIndex(([id]) => id === state.view);
    $('.page-head').insertAdjacentHTML('afterbegin', `<nav class="return-navigation" aria-label="返回导航">${go('home', '返回工作台', 'house', 'quiet')}${index > 0 ? go(steps[index - 1][0], `返回${steps[index - 1][1]}`, 'arrow-left', 'quiet') : ''}</nav>`);
    add($('.content'), `<nav class="stage-navigation" aria-label="阶段操作"><div>${index > 0 ? go(steps[index - 1][0], `返回${steps[index - 1][1]}`, 'arrow-left', 'quiet') : go('home', '返回工作台', 'arrow-left', 'quiet')}</div><span class="stage-position">${String(index + 1).padStart(2, '0')} / 07</span><div>${index < steps.length - 1 ? go(steps[index + 1][0], `保存并进入${steps[index + 1][1]}`, 'arrow-right', 'primary') : go('shots', '返回分镜编辑', 'pencil')}</div></nav>`);
    if (state.view === 'script') add($('.editor-toolbar'), iconButton('workbench-copy-script', '复制脚本文本', 'clipboard-copy'));
    if (state.view === 'shots') {
      $$('[data-shot="status"]').forEach(el => { el.dataset.status = el.value; el.addEventListener('change', () => { el.dataset.status = el.value; }); });
      add($('.section-head .actions'), iconButton('workbench-duration', '批量设置镜头时长', 'timer', p.shots.length ? '' : 'disabled'));
      add($('.section-head .actions'), iconButton('workbench-compact', compact ? '展开全部镜头' : '收起全部镜头', compact ? 'chevrons-up-down' : 'chevrons-down-up'));
      add($('.section-head .actions'), iconButton('workbench-export-shots', '下载分镜 JSON', 'download'));
      $$('.shot').forEach((el, i) => {
        add($('.shot-footer .actions', el), iconButton('workbench-duplicate-shot', '复制镜头', 'copy-plus', `data-index="${i}" ${p.shots.length >= 120 ? 'disabled' : ''}`));
        add($('.shot-footer .actions', el), iconButton('workbench-shot-assets', '查看镜头素材', 'images', `data-index="${i}"`));
        $('.shot-body', el).hidden = compact;
      });
    }
    if (state.view === 'assets') {
      $$('[data-action="import-asset"]').forEach(el => {
        el.innerHTML = `${icon('upload')}本地上传`;
        el.classList.add('primary');
      });
      add($('.content > section > .section-head .actions'), iconButton('workbench-shot-help', '关联镜头说明', 'circle-help'));
      const options = [['*', '全部镜头'], ['', '公共素材'], ...p.shots.map((s, i) => [s.id, `${String(i + 1).padStart(2, '0')} · ${s.scene || s.id}`])];
      if (!options.some(([id]) => id === assetShot)) assetShot = '*';
      $('.asset-grid, .empty', $('.generation-toolbar')?.nextElementSibling)?.insertAdjacentHTML('beforebegin', `<div class="asset-filters"><label for="asset-shot-filter">关联镜头</label><select id="asset-shot-filter">${options.map(([id, name]) => `<option value="${esc(id)}" ${id === assetShot ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>${iconButton('workbench-clear-filter', '清除素材筛选', 'filter-x')}<span class="small-text muted" id="asset-filter-count"></span></div>`);
      $('#asset-shot-filter')?.addEventListener('change', event => { assetShot = event.target.value; filterAssets(); });
      $$('.asset-item').forEach(el => {
        const id = $('[data-asset-shot]', el).dataset.assetShot;
        const asset = p.assets.find(a => a.id === id);
        add($('.asset-info', el), `<div class="actions asset-tools">${iconButton('workbench-preview-asset', '预览素材', 'maximize-2', `data-id="${esc(id)}"`)}${asset.kind === 'image' ? iconButton('pipeline-edit-image', '继续修改', 'image-plus', `data-id="${esc(id)}"`) : ''}<a class="download-button" href="${esc(asset.url)}" download="${esc(asset.name)}" title="下载素材" aria-label="下载素材">${icon('download')}</a></div>`);
      });
      $$('.asset-item').forEach(el => add($('.asset-tools', el), iconButton('workbench-rename-asset', '重命名素材', 'pencil', `data-id="${esc($('[data-asset-shot]', el).dataset.assetShot)}"`)));
      filterAssets();
    }
    if (state.view === 'edit') {
      add($('.section-head .actions'), go('assets', '查看素材', 'images'));
      add($('.section-head .actions'), go('workflow', '输出规格', 'sliders-horizontal'));
    }
  }
  function filterAssets() {
    let visible = 0;
    const items = $$('.asset-item');
    for (const el of items) {
      const asset = state.project.assets.find(a => a.id === $('[data-asset-shot]', el).dataset.assetShot);
      el.hidden = assetShot !== '*' && (asset.shotId || '') !== assetShot;
      if (!el.hidden) visible++;
    }
    if ($('#asset-filter-count')) $('#asset-filter-count').textContent = `${visible} / ${items.length} 项`;
    $('#asset-filter-empty')?.remove();
    if (items.length && !visible) add($('.asset-grid'), '<p id="asset-filter-empty" class="muted">此镜头暂无当前类型的素材</p>');
  }
  function durationDialog() {
    showModal('批量设置镜头时长', `<form id="duration-form"><div class="fields">${field('分配方式', 'durationMode', 'equal', { select: [['equal', '均分目标总时长'], ['fixed', '每个镜头设为相同时长']] })}${field('每镜时长 / 秒', 'durationValue', 5, { type: 'number', min: .01, step: .01 })}</div><p class="small-text muted gap-top">${state.project.shots.length} 个镜头 · 目标 ${state.project.brief.duration} 秒</p></form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="duration-form">${icon('check')}应用时长</button>`);
    const value = $('[name="durationValue"]');
    value.disabled = true;
    $('[name="durationMode"]').addEventListener('change', event => { value.disabled = event.target.value === 'equal'; });
    $('#duration-form').addEventListener('submit', event => {
      event.preventDefault();
      const shots = state.project.shots;
      const equal = $('[name="durationMode"]').value === 'equal';
      const cents = Math.round(Number(state.project.brief.duration) * 100);
      const base = Math.floor(cents / shots.length);
      const durations = shots.map((_, i) => equal ? (base + (i < cents % shots.length ? 1 : 0)) / 100 : Number(value.value));
      if (durations.some(d => !Number.isFinite(d) || d < .01 || d > 600)) { $('#modal-error').textContent = '每镜时长必须在 0.01 至 600 秒之间。'; return; }
      shots.forEach((shot, i) => { shot.duration = durations[i]; });
      markChanged('shots'); $('#modal').close(); render(); toast('镜头时长已更新，分镜需重新审核');
    });
  }
  async function renameAsset(id) {
    await saveProject();
    const asset = state.project.assets.find(a => a.id === id);
    if (!asset) throw new Error('素材已不存在，请刷新列表。');
    const projectId = state.project.id;
    showModal('重命名素材', `<form id="rename-asset-form">${field('素材名称', 'name', asset.name, { required: true, full: true })}</form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="rename-asset-form">${icon('check')}保存</button>`);
    const input = $('#rename-asset-form [name="name"]');
    input.maxLength = 200; input.focus(); input.select();
    $('#rename-asset-form').addEventListener('submit', async event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) { modalError('请输入素材名称。'); input.focus(); return; }
      const submit = $('button[form="rename-asset-form"]');
      submit.disabled = true; setModalBusy(true); lockEditing(true);
      try {
        if (state.project.id !== projectId) throw new Error('项目已切换，请重新打开素材。');
        state.project = await api(`/api/projects/${projectId}/assets/${id}`, { method: 'PATCH', body: { name, revision: state.project.revision } });
        $('#modal').close(); render(); toast('素材已重命名');
      } catch (error) { modalError(error); }
      finally { submit.disabled = false; setModalBusy(false); lockEditing(false); }
    });
  }
  async function handle(action, el) {
    if (action === 'workbench-rename-asset') { await renameAsset(el.dataset.id); return; }
    if (action === 'workbench-shot-help') {
      showModal('关联镜头', '<p>关联镜头就是把这份素材分配给某个分镜。例如，将图片关联到镜头1，它就会出现在镜头1的素材与合成候选中。</p><p>未关联的素材属于项目公共素材，适合通用参考图和背景音乐。关联不会复制文件，也不等于锁定最终画面；最终采用的画面可在制作工作流中指定。</p>', button('close-modal', '关闭', 'x'));
    } else if (action === 'workbench-refresh-projects') {
      const data = await api('/api/bootstrap'); state.projects = data.projects; render(); toast('项目列表已刷新');
    } else if (action === 'workbench-copy-script') await copy(state.project.script);
    else if (action === 'workbench-duration') durationDialog();
    else if (action === 'workbench-compact') { compact = !compact; render(); }
    else if (action === 'workbench-duplicate-shot') {
      if (state.project.shots.length >= 120) throw new Error('一个项目最多支持 120 个镜头。');
      const index = Number(el.dataset.index);
      const shot = structuredClone(state.project.shots[index]);
      Object.assign(shot, { id: `shot-${crypto.randomUUID().slice(0, 8)}`, scene: `${shot.scene || `镜头${index + 1}`}（副本）`, status: 'todo', subjectAssetId: '', firstFrameAssetId: '', selectedVisualId: '', assetPaths: [] });
      state.project.shots.splice(index + 1, 0, shot); markChanged('shots'); render(); toast('镜头已复制，请关联素材并检查总时长');
    } else if (action === 'workbench-shot-assets') {
      assetShot = state.project.shots[Number(el.dataset.index)].id;
      await navigate('assets');
    } else if (action === 'workbench-export-shots') {
      await saveProject();
      const url = URL.createObjectURL(new Blob([JSON.stringify({ shots: state.project.shots }, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'storyboard.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } else if (action === 'workbench-clear-filter') { assetShot = '*'; if ($('#asset-shot-filter')) $('#asset-shot-filter').value = '*'; filterAssets(); }
    else if (action === 'workbench-preview-asset') {
      const asset = state.project.assets.find(a => a.id === el.dataset.id);
      if (!asset) { toast('素材已不存在，请刷新列表。', true); return; }
      const media = asset.kind === 'image' ? `<img src="${esc(asset.url)}" alt="${esc(asset.name)}">` : `<${asset.kind} src="${esc(asset.url)}" controls preload="metadata"></${asset.kind}>`;
      showModal('素材预览', `<p class="asset-preview-name">${esc(asset.name)}</p><div class="asset-preview">${media}</div>`, button('close-modal', '关闭', 'x') + (asset.kind === 'image' ? button('pipeline-edit-image', '继续修改', 'image-plus', 'primary', `data-id="${esc(asset.id)}"`) : ''), true);
    }
  }
  return { enhance, handle };
}
