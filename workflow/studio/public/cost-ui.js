const money = value => Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 6 });
const units = { task: '次请求', second: '秒', character: '千字符' };
const statuses = { reserved: '预算占用', estimated: '完成 · 估算入账', confirmed: '已核对实付', unverified: '费用待核实', released: '未提交成功 · 已释放' };

export function attachEstimate({ form, api, projectId, input, esc }) {
  const host = document.createElement('div'); host.className = 'notice gap-top cost-estimate'; host.setAttribute('aria-live', 'polite'); form.append(host);
  let timer, sequence = 0;
  async function refresh() {
    const request = ++sequence, data = input();
    if (data.method === 'skill') { host.hidden = true; return; }
    host.hidden = false;
    if (!data.profileId) { host.textContent = '预计费用：请选择接口'; return; }
    host.textContent = '正在计算预计费用…';
    try {
      const result = await api(`/api/projects/${projectId}/estimate`, { method: 'POST', body: data });
      if (request !== sequence || !host.isConnected) return;
      host.innerHTML = result.estimates.map((row, i) => `<div>${i ? '后续字幕' : '本次生成'}：${row.amount == null ? '未定价' : `${money(row.amount)} ${esc(row.currency)} · ${row.source === 'mcp' ? esc(row.note || 'MCP 实时报价') : `${money(row.quantity)} ${units[row.unit]} × ${money(row.unitPrice)}`}`}</div>`).join('') + `<div class="small-text muted">${result.budget > 0 ? `剩余预算 ${money(result.remaining)} ${esc(result.currency)}` : '预算上限未设置'} · 实付待核对</div>${result.reason ? `<div class="job-error">${esc(result.reason)}</div>` : ''}`;
    } catch (error) { if (request === sequence && host.isConnected) host.textContent = error.message; }
  }
  const schedule = () => { clearTimeout(timer); sequence++; timer = setTimeout(() => { if (form.isConnected) void refresh(); }, 250); };
  form.addEventListener('input', schedule); form.addEventListener('change', schedule);
  // Model pickers rebuild their hidden input when the selection changes.
  const observer = new MutationObserver(records => { if (records.some(r => !host.contains(r.target))) schedule(); });
  observer.observe(form, { childList: true, subtree: true });
  form.closest('dialog')?.addEventListener('close', () => { observer.disconnect(); clearTimeout(timer); sequence++; }, { once: true });
  void refresh();
}

export async function editPricing(ctx, index) {
  const { state, $, field, button, icon, showModal, modalError, saveConfig, render, toast } = ctx;
  const profile = state.config.profiles[index];
  const value = profile.pricing || { unitPrice: '', unit: 'task', currency: 'CNY', models: [] };
  showModal('模型计费单价', `<form id="pricing-form"><div class="fields">${field('计费币种', 'currency', value.currency, { select: [['CNY', 'CNY'], ['USD', 'USD'], ['CREDIT', '积分']] })}${field('计费单位', 'unit', value.unit, { select: [['task', '每次请求'], ['second', '每秒'], ['character', '每千字符']] })}${field('默认单价 · 留空表示未定价', 'unitPrice', value.unitPrice ?? '', { type: 'number', min: 0, max: 1e8, step: 'any', full: true })}</div><div id="model-prices">${value.models.map((row, i) => priceRow(row, i)).join('')}</div>${button('price-add-row', '模型专用单价', 'plus', 'quiet small')}</form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="pricing-form">${icon('save')}保存单价</button>`);
  function priceRow(row = {}, i = 0) { return `<div class="fields gap-top price-row" data-price-row>${field('模型 ID', `model-${i}`, row.model || '')}${field('该模型单价', `price-${i}`, row.unitPrice ?? '', { type: 'number', min: 0, max: 1e8, step: 'any' })}${ctx.iconButton('price-remove-row', '移除模型单价', 'trash-2', 'type="button"')}</div>`; }
  let nextRow = value.models.length;
  if (profile.protocol === 'jimeng-member' || (profile.protocol === 'vidu-mcp' && profile.mcpAdapter === 'native')) {
    $('#pricing-form').insertAdjacentHTML('afterbegin', field('价格来源', 'source', value.source || 'manual', { select: [['manual', '手动单价'], ['mcp', 'MCP 自动积分报价']] }));
    const syncSource = () => {
      const automatic = $('#pricing-form [name="source"]').value === 'mcp';
      if (automatic) { $('#pricing-form [name="currency"]').value = 'CREDIT'; $('#pricing-form [name="unit"]').value = 'task'; }
      $('#pricing-form').querySelectorAll('input, select:not([name="source"]), button').forEach(node => { node.disabled = automatic; });
    };
    $('#pricing-form [name="source"]').addEventListener('change', syncSource); syncSource();
  }
  $('[data-action="price-add-row"]', $('#modal')).addEventListener('click', e => { e.preventDefault(); $('#model-prices').insertAdjacentHTML('beforeend', priceRow({}, nextRow++)); ctx.icons(); });
  $('[data-action="price-add-row"]', $('#modal')).type = 'button';
  $('#pricing-form').addEventListener('click', event => { event.target.closest('[data-action="price-remove-row"]')?.closest('[data-price-row]')?.remove(); });
  ctx.icons();
  $('#pricing-form').addEventListener('submit', async event => {
    event.preventDefault(); const submit = $('button[form="pricing-form"]'); submit.disabled = true;
    const data = new FormData(event.target), previous = profile.pricing;
    profile.pricing = { currency: data.get('currency'), unit: data.get('unit'), unitPrice: data.get('unitPrice'), models: [...event.target.querySelectorAll('[data-price-row]')].map(row => ({ model: row.querySelector('input').value.trim(), unitPrice: row.querySelectorAll('input')[1].value })).filter(row => row.model || row.unitPrice !== '') };
    if (data.get('source') === 'mcp') profile.pricing = { source: 'mcp' };
    state.configDirty = true;
    try { await saveConfig(); $('#modal').close(); render(); toast('模型单价已保存'); }
    catch (error) { profile.pricing = previous; modalError(error); }
    finally { submit.disabled = false; }
  });
}

export function ledgerView(report, { esc, button }) {
  return `<div class="section-head"><h3>生成任务账本</h3>${button('workflow-refresh-costs', '刷新费用', 'refresh-cw', 'quiet small')}</div><p>已核对 ${money(report.confirmed)} · 完成估算 ${money(report.estimated)} · 占用 / 待核实 ${money(report.reserved)} ${esc(report.currency)}</p><p class="small-text muted">手动费用 ${money(report.manual)} · 合计占用 ${money(report.committed)} ${esc(report.currency)}${report.remaining !== null ? ` · 剩余 ${money(report.remaining)}` : ' · 未设置预算上限'}</p>${report.unknown || report.foreign ? `<p class="job-error">${report.unknown} 项未定价 · ${report.foreign} 项不同币种，未计入上述金额</p>` : ''}<div class="job-list">${report.entries.map(row => `<div class="job-row"><div class="job-detail"><strong>${esc(row.title)}${row.deleted ? ' · 记录已删除' : ''}</strong><span class="small-text">${statuses[row.status]} · ${row.amount == null ? '未定价' : `${money(row.amount)} ${esc(row.currency)}`}</span><span class="small-text muted">${esc(row.estimate.profileName)} · ${esc(row.estimate.model || '默认模型')}${row.estimate.amount != null ? ` · 原预估 ${money(row.estimate.amount)} ${esc(row.estimate.currency)}` : ''}</span>${row.note ? `<span class="small-text muted">${esc(row.note)}</span>` : ''}</div>${row.editable ? button('workflow-reconcile-cost', '核对费用', 'receipt', 'quiet small', `data-id="${esc(row.jobId)}"`) : ''}</div>`).join('') || '<p class="small-text muted">暂无生成任务费用</p>'}</div>`;
}

export function reconcileCost(ctx, row, onSaved) {
  const { state, $, field, button, icon, api, showModal, modalError } = ctx;
  const projectId = state.project.id;
  showModal('核对任务实付', `<form id="reconcile-cost-form"><div class="fields">${field('实际扣费 · 确认未扣费填写 0', 'amount', row.amount ?? '', { type: 'number', min: 0, max: 1e8, step: 'any', required: true })}${field('币种', 'currency', row.currency || state.project.workflow.currency, { select: ['CNY', 'USD', 'CREDIT'] })}${field('核对备注', 'note', row.note || '', { textarea: true, full: true })}</div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" type="submit" form="reconcile-cost-form">${icon('check')}保存实付</button>`);
  $('#reconcile-cost-form').addEventListener('submit', async event => {
    event.preventDefault(); const submit = $('button[form="reconcile-cost-form"]'); submit.disabled = true;
    try { const report = await api(`/api/projects/${projectId}/costs/${row.jobId}`, { method: 'PATCH', body: { ...Object.fromEntries(new FormData(event.target)), updatedAt: row.updatedAt } }); $('#modal').close(); if (state.project?.id === projectId) onSaved(report); }
    catch (error) { modalError(error); }
    finally { submit.disabled = false; }
  });
}
