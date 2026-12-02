import { ledgerView, reconcileCost } from './cost-ui.js';

export function createWorkflow(ctx) {
  const { state, $, $$, esc, field, button, iconButton, api, render, showModal, setDirty, saveProject, toast, lockEditing, setModalBusy } = ctx;
  let catalog = { stages: [], skills: [] };
  let costReport;
  async function refreshCosts() {
    const id = state.project?.id; if (!id) return;
    const report = await api(`/api/projects/${id}/costs`);
    if (state.project?.id !== id) return;
    costReport = { ...report, projectId: id };
    const host = $('#generation-costs'); if (host) { host.innerHTML = ledgerView(report, ctx); ctx.icons(); }
  }
  async function load() { catalog = await api('/api/workflow-catalog'); }
  function view() {
    const p = state.project, w = p.workflow;
    const money = w.costs.reduce((sum, c) => sum + c.amount, 0);
    const options = [['todo', '待处理'], ['working', '进行中'], ['review', '待确认'], ['done', '已完成']];
    return `<section><div class="section-head"><h2>制作工作流</h2><span class="badge">v1.2</span></div>
      <div class="workflow-stages">${catalog.stages.map((name, i) => `<div class="band" data-stage-index="${i}"><div class="section-head"><h3>${i} · ${esc(name)}</h3>${field('阶段状态', 'status', w.stages[i].status, { scope: 'stage', index: i, select: options })}</div>${field('制作记录 / 审核意见', 'notes', w.stages[i].notes, { scope: 'stage', index: i, textarea: true, rows: 2 })}<div class="actions gap-top">${catalog.skills.filter(s => s.stages.includes(i)).map(s => button('workflow-skill', esc(s.name), 'book-open', 'quiet small', `data-name="${esc(s.name)}" ${s.installed ? '' : 'disabled'}`)).join('')}</div></div>`).join('')}</div>
      <div class="band"><h2>主体、首帧与采用画面</h2>${p.shots.map((s, i) => `<div class="band" data-lock-index="${i}"><h3>${esc(s.scene || s.id)}</h3><div class="fields">${['subjectAssetId', 'firstFrameAssetId', 'selectedVisualId'].map((key, j) => field(['锁定主体参考图', '锁定首帧', '锁定合成画面'][j], key, s[key] || '', { scope: 'lock', index: i, select: [['', j === 2 ? '自动选择最新视频 / 图片' : '未锁定'], ...p.assets.filter(a => j === 2 ? ['image', 'video'].includes(a.kind) && a.shotId === s.id : a.kind === 'image').map(a => [a.id, a.name])] })).join('')}</div></div>`).join('')}</div>
      <div class="band"><h2>输出规格</h2><div class="fields">${[['width', '宽度 / px', 256, 4096, 2], ['height', '高度 / px', 256, 4096, 2], ['fps', '帧率', 1, 60, 1], ['bitrateMbps', '目标码率 / Mbps', 1, 100, .1]].map(([key, label, min, max, step]) => field(label, key, p.production[key], { scope: 'production', type: 'number', min, max, step })).join('')}</div></div>
      <div class="band"><div class="section-head"><h2>预算与费用</h2>${button('workflow-add-cost', '记录费用', 'plus')}</div><div class="fields">${field('预算', 'budget', w.budget, { scope: 'ledger', type: 'number', min: 0, max: 1e8, step: .01 })}${field('币种', 'currency', w.currency, { scope: 'ledger', select: ['CNY', 'USD'] })}</div><p class="gap-top ${w.budget && money > w.budget ? 'job-error' : ''}">已记录：${money.toFixed(2)} ${esc(w.currency)}</p>${w.costs.map((c, i) => `<div class="row gap-top" data-cost-index="${i}">${field('项目 / 任务编号', 'label', c.label, { scope: 'cost', index: i })}${field('实际费用', 'amount', c.amount, { scope: 'cost', index: i, type: 'number', min: 0, max: 1e8, step: .01 })}${iconButton('workflow-remove-cost', '删除费用记录', 'trash-2', `data-index="${i}"`)}</div>`).join('')}</div>
      <div class="band">${button('save-project', '保存', 'save', 'primary')}</div></section>`;
  }
  function bind() {
    if (state.view === 'workflow') {
      const currency = $('[data-ledger="currency"]');
      if (currency && ![...currency.options].some(option => option.value === 'CREDIT')) currency.add(new Option('积分', 'CREDIT'));
      if (currency) currency.value = state.project.workflow.currency;
      const budgetInput = $('[data-ledger="budget"]');
      if (budgetInput) $(`label[for="${budgetInput.id}"]`).textContent = '预算上限 · 0 表示不限';
      const budget = $('[data-ledger="budget"]')?.closest('.band');
      const manualTotal = budget?.querySelector('p.gap-top');
      if (manualTotal) manualTotal.textContent = `手动费用：${state.project.workflow.costs.reduce((sum, row) => sum + row.amount, 0).toFixed(2)} ${state.project.workflow.currency}`;
      if (budget && !$('#generation-costs')) budget.insertAdjacentHTML('beforeend', '<div id="generation-costs" class="gap-top"></div>');
      void refreshCosts().catch(error => { const host = $('#generation-costs'); if (host) host.textContent = error.message; });
    }
    $$('[data-stage-index]').forEach(el => {
      const stage = Number(el.dataset.stageIndex);
      const imported = state.skillLibrary?.skills.filter(s => !s.builtin && s.stages.includes(stage)) || [];
      $('.actions', el)?.insertAdjacentHTML('beforeend', imported.map(s => button('skills-read', esc(s.name), 'book-open', 'quiet small', `data-id="${esc(s.id)}"`)).join(''));
    });
    ctx.icons();
    $$('[data-stage="status"]').forEach(el => {
      const color = () => { el.dataset.status = el.value; el.closest('[data-stage-index]').dataset.status = el.value; };
      color(); el.addEventListener('change', color);
    });
    $$('[data-stage]').forEach(el => el.addEventListener('input', () => { state.project.workflow.stages[Number(el.closest('[data-stage-index]').dataset.stageIndex)][el.dataset.stage] = el.value; setDirty(); }));
    $$('[data-production]').forEach(el => el.addEventListener('input', () => { state.project.production[el.dataset.production] = Number(el.value); setDirty(); }));
    $$('[data-ledger]').forEach(el => el.addEventListener('input', () => { state.project.workflow[el.dataset.ledger] = el.type === 'number' ? Number(el.value) : el.value; setDirty(); }));
    $$('[data-cost]').forEach(el => el.addEventListener('input', () => { state.project.workflow.costs[Number(el.closest('[data-cost-index]').dataset.costIndex)][el.dataset.cost] = el.type === 'number' ? Number(el.value) : el.value; setDirty(); }));
    $$('[data-lock]').forEach(el => el.addEventListener('change', () => { state.project.shots[Number(el.closest('[data-lock-index]').dataset.lockIndex)][el.dataset.lock] = el.value; state.project.reviews.assets = false; setDirty(); }));
    $$('[data-audio-role]').forEach(el => el.addEventListener('change', async () => {
      try { await saveProject(); lockEditing(true); const asset = state.project.assets.find(a => a.id === el.dataset.audioRole); state.project = await api(`/api/projects/${state.project.id}/assets/${asset.id}`, { method: 'PATCH', body: { revision: state.project.revision, shotId: asset.shotId, audioRole: el.value } }); render(); }
      catch(e) { toast(e.message, true); }
      finally { lockEditing(false); }
    }));
  }
  async function handle(action, el) {
    if (action === 'workflow-refresh-costs') { await saveProject(); await refreshCosts(); }
    if (action === 'workflow-reconcile-cost') {
      if (costReport?.projectId !== state.project.id) return;
      const row = costReport.entries.find(row => row.jobId === el.dataset.id && !row.followup);
      if (row) reconcileCost(ctx, row, report => { costReport = { ...report, projectId: state.project.id }; render(); });
    }
    if (action === 'workflow-skill') { const s = catalog.skills.find(s => s.name === el.dataset.name); if (s) showModal(esc(s.name), `<pre>${esc(s.source)}</pre>`); }
    if (action === 'workflow-add-cost') { state.project.workflow.costs.push({ label: '', amount: 0 }); setDirty(); render(); }
    if (action === 'workflow-remove-cost') { state.project.workflow.costs.splice(Number(el.dataset.index), 1); setDirty(); render(); }
    if (action === 'workflow-captions') {
      await saveProject();
      showModal('导入字幕', `<form id="caption-form"><div class="fields">${field('镜头', 'shotId', state.project.shots[0]?.id || '', { select: state.project.shots.map(s => [s.id, s.scene || s.id]) })}${field('SRT · 时间相对镜头起点', 'srt', '', { textarea: true, full: true, rows: 10 })}</div></form>`, '<button form="caption-form" type="submit" class="primary">导入字幕</button>');
      $('#caption-form').addEventListener('submit', async event => {
        event.preventDefault();
        const submit = $('button[form="caption-form"]'); submit.disabled = true;
        setModalBusy(true); lockEditing(true);
        try { state.project = await api(`/api/projects/${state.project.id}/captions`, { method: 'POST', body: { ...Object.fromEntries(new FormData(event.target)), revision: state.project.revision } }); $('#modal').close(); render(); toast('字幕已导入'); }
        catch(e) { toast(e.message, true); } finally { submit.disabled = false; setModalBusy(false); lockEditing(false); }
      });
    }
  }
  return { view, load, bind, handle };
}
