export function createOfficialModels({ state, esc, icon, api, toast, icons }) {
  let busy = false;
  const status = catalog => catalog.syncedAt ? `已同步 ${catalog.models.length} 个接入点 · ${new Date(catalog.syncedAt).toLocaleString()}` : '尚未同步';
  function view() {
    const catalog = state.config.officialModels || {};
    return `<section class="official-settings" aria-label="火山方舟官方模型"><details><summary>${icon('cloud-download')} 火山方舟官方模型 <span class="badge ${catalog.hasCredentials ? 'green' : ''}">${catalog.hasCredentials ? '已配置查询凭据' : '待配置'}</span></summary><form id="official-model-form"><div class="fields"><div class="field"><label for="ark-region">区域</label><input id="ark-region" name="region" value="${esc(catalog.region || 'cn-beijing')}" required></div><div class="field"><label for="ark-project">云项目名称 · 可选</label><input id="ark-project" name="projectName" value="${esc(catalog.projectName || '')}"></div><div class="field"><label for="ark-ak">Access Key ID</label><input id="ark-ak" name="accessKey" type="password" autocomplete="new-password" placeholder="留空保留已保存凭据"></div><div class="field"><label for="ark-sk">Secret Access Key</label><input id="ark-sk" name="secretKey" type="password" autocomplete="new-password" placeholder="留空保留已保存凭据"></div></div><p class="small-text muted">查询权限：ark:ListEndpoints。生成调用仍使用各接口的 API 密钥。列表范围为当前账号、区域和云项目的接入点。</p><div class="row wrap"><button type="submit">${icon('save')}保存查询配置</button><button type="button" data-official-sync>${icon('refresh-cw')}同步官方模型</button><button type="button" data-official-clear>${icon('key-round')}清除查询凭据</button></div><p class="small-text" id="official-model-status" role="status">${status(catalog)}</p></form></details></section>`;
  }
  function bind() {
    const form = document.querySelector('#official-model-form');
    if (!form) return;
    for (const entry of document.querySelectorAll('[data-profile-index]')) {
      const p = state.config.profiles[Number(entry.dataset.profileIndex)];
      if (['jimeng-member', 'kling-api', 'openai-images'].includes(p.protocol)) continue;
      const fields = entry.querySelector('.fields');
      if (fields && !fields.querySelector('[data-profile="modelCatalog"]')) fields.insertAdjacentHTML('beforeend', `<div class="field"><label for="catalog-${esc(p.id)}">官方模型来源</label><select id="catalog-${esc(p.id)}" data-profile="modelCatalog" ${p.protocol === 'jimeng-mcp' ? 'disabled' : ''}><option value="">手动模型列表</option><option value="volcengine" ${p.modelCatalog === 'volcengine' || p.protocol === 'jimeng-mcp' ? 'selected' : ''}>火山方舟 · 账号接入点</option></select></div>`);
    }
    async function run(mode) {
      if (busy) return;
      busy = true;
      const output = form.querySelector('[role="status"]');
      const values = Object.fromEntries(new FormData(form));
      const controls = [...form.querySelectorAll('input, button')];
      controls.forEach(el => el.disabled = true);
      try {
        output.textContent = mode === 'sync' ? '正在同步官方接入点…' : '正在保存…';
        state.config.officialModels = await api('/api/official-models', { method: 'PUT', body: mode === 'clear' ? { clearCredentials: true } : values });
        form.elements.accessKey.value = ''; form.elements.secretKey.value = '';
        const badge = form.closest('details').querySelector('.badge');
        badge.textContent = state.config.officialModels.hasCredentials ? '已配置查询凭据' : '待配置';
        badge.className = `badge ${state.config.officialModels.hasCredentials ? 'green' : ''}`;
        if (mode === 'sync') state.config.officialModels = await api('/api/official-models/sync', { method: 'POST', body: {} });
        output.textContent = mode === 'clear' ? '查询凭据与缓存已清除' : status(state.config.officialModels);
        toast(mode === 'sync' ? '官方模型列表已更新' : '查询配置已保存');
      } catch (error) { output.textContent = error.message; toast(error.message, true); }
      finally { busy = false; controls.forEach(el => el.disabled = false); }
    }
    form.addEventListener('submit', event => { event.preventDefault(); run('save'); });
    form.querySelector('[data-official-sync]').addEventListener('click', () => run('sync'));
    form.querySelector('[data-official-clear]').addEventListener('click', () => run('clear'));
    icons();
  }
  return { view, bind };
}
