import { klingModels } from './kling-models.js';
import { mcpModels } from './mcp-models.js';
import { memberReferenceMode } from './jimeng-capabilities.js';
export const modelSwitchSupported = profile => profile && (['jimeng-mcp', 'jimeng-member', 'kling-local', 'kling-api'].includes(profile.protocol) || JSON.stringify(profile.requestTemplate || {}).includes('{{model}}'));

export function generationSelection(state, capability) {
  const profiles = state.config.profiles.filter(p => p.capability === capability);
  const saved = state.project?.creationDrafts?.selections?.[capability];
  const profile = profiles.find(p => p.id === saved?.profileId) || profiles.find(p => p.id === state.config.activeProfiles?.[capability]) || profiles[0];
  return { profileId: profile?.id || '', model: profile && saved && profile.id === saved.profileId ? saved.model : profile?.model || profile?.defaultModel || '' };
}

export function attachModelPicker({ host, state, capability, esc, icon, setDirty, onChange = () => {}, initialSelection }) {
  const profiles = state.config.profiles.filter(p => p.capability === capability);
  let selection = initialSelection && profiles.some(p => p.id === initialSelection.profileId) ? { ...initialSelection } : generationSelection(state, capability);
  const prefix = host.id;
  host.innerHTML = `<div class="model-picker"><div class="field"><label for="${prefix}-service">服务 / API 或 MCP</label><select id="${prefix}-service" name="profileId">${profiles.length ? profiles.map(p => `<option value="${esc(p.id)}" ${p.id === selection.profileId ? 'selected' : ''}>${esc(p.name)}</option>`).join('') : '<option value="">尚未配置服务</option>'}</select></div><div class="field"><label id="${prefix}-label">模型</label><button type="button" id="${prefix}-model" class="model-trigger" aria-label="选择模型" aria-haspopup="listbox" aria-expanded="false" popovertarget="${prefix}-menu"></button><input type="hidden" name="model"></div><div class="field full" id="${prefix}-custom-wrap" hidden><label for="${prefix}-custom">模型 ID</label><input id="${prefix}-custom" placeholder="填写服务商提供的完整模型 ID" maxlength="200" autocomplete="off"></div><p class="small-text muted full" id="${prefix}-note"></p></div><div id="${prefix}-menu" class="model-menu" popover="auto"><div class="model-search">${icon('search')}<input type="search" aria-label="搜索模型" placeholder="搜索模型名称、版本或接入点" autocomplete="off"></div><div class="model-options" role="listbox" aria-label="可选模型"></div><div class="model-menu-footer"><span class="small-text muted" data-catalog-status></span><button type="button" data-model-sync title="同步官方模型" aria-label="同步官方模型">${icon('refresh-cw')}</button></div><p class="model-menu-error" role="status"></p></div>`;
  const service = host.querySelector('[name="profileId"]');
  const trigger = host.querySelector(`#${prefix}-model`);
  const menu = host.querySelector('.model-menu');
  const search = menu.querySelector('input');
  const options = menu.querySelector('.model-options');
  const hidden = host.querySelector('[name="model"]');
  const custom = host.querySelector(`#${prefix}-custom`);
  const wrap = host.querySelector(`#${prefix}-custom-wrap`);
  const note = host.querySelector(`#${prefix}-note`);
  const sync = menu.querySelector('[data-model-sync]');
  const error = menu.querySelector('[role="status"]');
  const profile = () => profiles.find(p => p.id === selection.profileId);
  const member = () => profile()?.protocol === 'jimeng-member';
  const kling = () => profile()?.protocol === 'kling-api';
  const official = () => !member() && (profile()?.protocol === 'jimeng-mcp' || profile()?.modelCatalog === 'volcengine');
  const memberState = () => state.jimengMembership?.[selection.profileId];
  const nativeMcp = () => profile()?.mcpAdapter === 'native';
  const catalog = () => nativeMcp() ? mcpModels(profile()).map(m => ({ ...m, source: 'mcp-schema' })) : kling() ? klingModels.map(m => ({ ...m, source: 'kling-docs', version: `3–${m.maxDuration} 秒 · ${m.resolutions.join(' / ')}` })) : member() ? memberState()?.models || [] : official() ? state.config.officialModels?.models || [] : [];
  host.querySelector('.model-picker').insertAdjacentHTML('beforeend', `<div class="field full member-account" hidden><span role="status" data-member-status></span><div class="actions"><button type="button" data-member-login>${icon('log-in')}登录即梦</button><button type="button" data-member-refresh>${icon('refresh-cw')}刷新账号与模型</button><a data-member-link target="_blank" rel="noopener noreferrer" hidden>打开即梦授权页</a></div></div>`);
  const accountPanel = host.querySelector('.member-account');
  async function memberRequest(action) {
    const id = selection.profileId;
    const response = await fetch(`/api/jimeng-member/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'X-Workflow-Token': state.token } });
    const result = await response.json(); if (!response.ok) throw new Error(result.error);
    if (action !== 'login') { state.jimengMembership ||= {}; state.jimengMembership[id] = result; }
    return result;
  }
  async function refreshMember(syncModels = false) {
    try { await memberRequest(syncModels ? 'sync' : 'state'); if (host.isConnected) { draw(); onChange(); } }
    catch (e) { accountPanel.querySelector('[data-member-status]').textContent = e.message; }
  }
  accountPanel.querySelector('[data-member-refresh]').addEventListener('click', async event => {
    const control = event.currentTarget; control.disabled = true;
    await refreshMember(true); control.disabled = false;
  });
  accountPanel.querySelector('[data-member-login]').addEventListener('click', async event => {
    const control = event.currentTarget; control.disabled = true;
    try {
      const result = await memberRequest('login');
      if (result.url) {
        const link = accountPanel.querySelector('[data-member-link]'); link.href = result.url; link.hidden = false; link.click();
        const id = selection.profileId; const deadline = Date.now() + 310000;
        const observe = async () => {
          if (!host.isConnected || selection.profileId !== id) return;
          await refreshMember();
          if (memberState()?.loggedIn) { link.hidden = true; await refreshMember(true); return; }
          if (Date.now() < deadline && memberState()?.auth === 'waiting') setTimeout(observe, 3000);
        };
        setTimeout(observe, 3000);
      } else await refreshMember(true);
    } catch (e) { accountPanel.querySelector('[data-member-status]').textContent = e.message; }
    finally { control.disabled = false; }
  });
  const status = item => item.availability === 'ready' ? '就绪 · 调用未验证' : item.availability === 'unavailable' ? '不可用' : '状态待确认';
  function remember() {
    hidden.value = selection.model;
    if (state.project) {
      state.project.creationDrafts ||= { home: '', image: '', video: '', mode: 'image' };
      state.project.creationDrafts.selections ||= {};
      state.project.creationDrafts.selections[capability] = { ...selection };
      setDirty();
    }
    onChange();
  }
  function rows() {
    const p = profile();
    const result = [...catalog()];
    for (const id of [p?.model || p?.defaultModel, ...(p?.models || []), selection.model].filter(Boolean)) {
      if (!result.some(row => row.id === id)) result.push({ id, name: id, source: 'manual' });
    }
    return result;
  }
  function drawOptions() {
    const query = search.value.trim().toLowerCase();
    const filtered = rows().filter(row => [row.id, row.name, row.modelName, row.version].join(' ').toLowerCase().includes(query));
    options.innerHTML = filtered.map(row => `<button type="button" role="option" aria-selected="${row.id === selection.model}" data-model-id="${esc(row.id)}" ${row.source === 'volcengine' && row.availability !== 'ready' ? 'disabled' : ''}><span class="model-option-icon">${icon(row.source === 'volcengine' ? 'cloud' : 'box')}</span><span class="model-option-copy"><strong>${esc(row.modelName || row.name)}</strong><small>${esc(row.version || '')}${row.version ? ' · ' : ''}${esc(row.modelName ? row.name : row.id)}</small>${row.modelName ? `<small>${esc(row.id)}</small>` : ''}<span class="badge ${row.availability === 'ready' ? 'green' : row.availability === 'unavailable' ? 'red' : ''}">${row.source === 'jimeng-member' ? '即梦官方目录 · 权益以报价为准' : row.source === 'volcengine' ? esc(status(row)) : '手动配置 · 未验证'}</span></span>${row.id === selection.model ? icon('check') : ''}</button>`).join('') + (!filtered.length ? '<p class="model-empty">没有匹配的模型</p>' : '') + '<button type="button" role="option" aria-selected="false" data-model-custom>填写其他模型 ID…</button>';
    sync.hidden = !official() && !member();
    if (kling()) {
      options.querySelector('[data-model-custom]')?.remove();
      for (const badge of options.querySelectorAll('.badge')) badge.textContent = '官方模型 · 生成调用未验证';
    }
    if (nativeMcp()) {
      if (profile().capability !== 'voice') options.querySelector('[data-model-custom]')?.remove();
      for (const badge of options.querySelectorAll('.badge')) badge.textContent = 'MCP 模型 · 生成调用未验证';
    }
    menu.querySelector('[data-catalog-status]').textContent = member() ? `即梦官方视频模型 · ${catalog().length} 个` : official() ? state.config.officialModels?.syncedAt ? `账号接入点 · ${catalog().length} 个 · 能力以官方文档为准` : '官方接入点尚未同步' : '当前服务的模型';
    window.lucide?.createIcons();
  }
  function draw() {
    const p = profile();
    const row = catalog().find(row => row.id === selection.model);
    trigger.innerHTML = `${icon('box')}<span>${esc(row?.modelName || row?.name || selection.model || '服务默认模型')}</span>${icon('chevron-down')}`;
    trigger.disabled = !modelSwitchSupported(p);
    hidden.value = selection.model;
    note.textContent = !p ? '请先添加服务配置。' : !modelSwitchSupported(p) ? '当前请求未配置模型参数；请在 API 配置的请求模板中使用 {{model}}。' : official() && row && row.availability !== 'ready' ? '已选接入点尚未就绪，请重新选择或同步状态。' : '';
    if (nativeMcp() && row?.version) note.textContent = row.version;
    accountPanel.hidden = !member();
    if (kling()) {
      note.textContent = !p.hasKey ? '请在 API 配置中保存可灵 API Key。' : '';
    }
    if (member()) {
      const value = memberState(); const a = value?.account;
      accountPanel.querySelector('[data-member-status]').textContent = value?.loggedIn ? `${a?.displayName || '即梦账号'} · ${a?.isVip === true ? '会员' : a?.isVip === false ? '非会员' : '会员状态未知'} · 可用积分 ${a?.availableCredits ?? '未知'}` : '即梦账号未登录或状态待刷新';
      if (row?.modes?.length) {
        const limits = row.modes.find(m => m.name === 't2v')?.flags?.find(f => f.flag === '--duration');
        note.textContent = `${row.modes.some(m => m.name === 't2v') ? '文生视频' : ''}${row.modes.some(m => m.name === 'first_last_frame') ? ' · 参考图生成' : ''}${limits ? ` · ${limits.min ?? ''}–${limits.max ?? ''} 秒` : ''} · 权益以即梦实时报价为准`;
        if (memberReferenceMode(row, { video: true })) note.textContent += ' · 参考视频';
        if (row.id === 'seedance_2.5_draft') note.textContent += ' · 样片最长保存 7 天，过期后不可转为正片';
      }
    }
    note.hidden = !note.textContent;
    drawOptions();
  }
  service.addEventListener('change', () => {
    const p = profiles.find(p => p.id === service.value);
    selection = { profileId: service.value, model: p?.model || p?.defaultModel || '' };
    wrap.hidden = true; custom.required = false; custom.value = ''; search.value = ''; draw(); remember();
    if (member()) refreshMember();
  });
  menu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    search.value = ''; error.textContent = ''; drawOptions();
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(440, innerWidth - 24);
    const below = innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const placeBelow = below >= 280 || below >= above;
    menu.style.width = `${width}px`;
    menu.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - width - 12))}px`;
    menu.style.maxHeight = `${Math.max(120, Math.min(480, placeBelow ? below : above))}px`;
    menu.style.top = placeBelow ? `${rect.bottom + 6}px` : 'auto';
    menu.style.bottom = placeBelow ? 'auto' : `${innerHeight - rect.top + 6}px`;
  });
  menu.addEventListener('toggle', event => { trigger.setAttribute('aria-expanded', String(event.newState === 'open')); if (event.newState === 'open') search.focus(); });
  search.addEventListener('input', drawOptions);
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); menu.hidePopover(); trigger.focus(); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const enabled = [...options.querySelectorAll('button:not(:disabled)')];
    const index = enabled.indexOf(document.activeElement);
    enabled[(index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]?.focus();
  });
  options.addEventListener('click', event => {
    const row = event.target.closest('button'); if (!row || row.disabled) return;
    const isCustom = row.hasAttribute('data-model-custom');
    wrap.hidden = !isCustom; custom.required = isCustom;
    if (isCustom) custom.value = selection.model;
    else selection.model = row.dataset.modelId;
    menu.hidePopover(); draw(); remember();
    if (isCustom) custom.focus(); else trigger.focus();
  });
  custom.addEventListener('input', () => { selection.model = custom.value.trim(); draw(); remember(); });
  sync.addEventListener('click', async () => {
    sync.disabled = true; error.textContent = '正在同步…';
    try {
      if (member()) { await memberRequest('sync'); draw(); onChange(); error.textContent = '即梦模型已更新'; return; }
      const response = await fetch('/api/official-models/sync', { method: 'POST', headers: { 'X-Workflow-Token': state.token } });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      state.config.officialModels = result; draw(); error.textContent = '官方列表已更新';
    } catch (e) { error.textContent = e.message; }
    finally { sync.disabled = false; }
  });
  draw();
  if (member()) refreshMember();
  return { getValue: () => ({ ...selection }) };
}
