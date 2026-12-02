export function attachReferencePicker({ form, select, fileInput, preview, kind, state, esc, icon, onChange }) {
  const label = kind === 'image' ? '参考图片' : '参考视频';
  const host = document.createElement('section');
  host.className = 'field full generation-reference';
  host.dataset.referenceKind = kind;
  select.closest('.field').before(host);
  host.innerHTML = `<div class="reference-heading"><strong>${label}</strong><span class="small-text muted">${kind === 'image' ? 'PNG / JPEG / WebP · 最大 20 MB' : 'MP4 / WebM · 最大 150 MB'}</span></div><div class="actions"><button type="button" data-reference-upload>${icon('upload')}本地上传</button><button type="button" data-reference-library aria-expanded="false">${icon('folder-open')}从素材库选择</button><button type="button" class="icon quiet" data-reference-clear aria-label="移除${label}" title="移除${label}" hidden>${icon('x')}</button></div><div class="reference-library" hidden><label class="sr-only" for="reference-search-${kind}">搜索${label}</label><input id="reference-search-${kind}" type="search" placeholder="搜索当前项目素材"><div class="reference-options" role="group" aria-label="${label}素材库"></div></div>`;
  const selectField = select.closest('.field');
  const fileField = fileInput.closest('.field');
  selectField.hidden = true;
  fileField.hidden = true;
  host.append(selectField, fileField, preview);
  const panel = host.querySelector('.reference-library');
  const toggle = host.querySelector('[data-reference-library]');
  const clear = host.querySelector('[data-reference-clear]');
  const search = host.querySelector('input[type="search"]');
  const options = host.querySelector('.reference-options');
  let previewId;
  function list() {
    const query = search.value.trim().toLocaleLowerCase();
    const assets = state.project.assets.filter(a => a.kind === kind && `${a.title || ''} ${a.name}`.toLocaleLowerCase().includes(query)).slice().reverse();
    options.innerHTML = assets.map(a => `<button type="button" class="reference-option" data-reference-id="${esc(a.id)}" aria-pressed="${a.id === select.value}">${kind === 'image' ? `<img src="${esc(a.url)}" alt="" loading="lazy">` : `<video src="${esc(a.url)}" preload="metadata" muted playsinline></video>`}<span>${esc(a.title || a.name)}</span></button>`).join('') || '<p class="small-text muted">当前项目没有匹配的素材</p>';
  }
  function refresh() {
    const asset = state.project.assets.find(a => a.id === select.value && a.kind === kind);
    clear.hidden = !select.value;
    preview.hidden = !asset;
    if (previewId !== asset?.id) {
      previewId = asset?.id;
      preview.innerHTML = asset ? `${kind === 'image' ? `<img src="${esc(asset.url)}" alt="${esc(asset.name)}">` : `<video src="${esc(asset.url)}" controls preload="metadata" playsinline></video>`}<span>${esc(asset.title || asset.name)}</span>` : '';
    }
    if (!panel.hidden) list();
  }
  host.querySelector('[data-reference-upload]').addEventListener('click', () => fileInput.click());
  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) { list(); search.focus(); }
  });
  clear.addEventListener('click', () => { select.value = ''; onChange(); refresh(); });
  search.addEventListener('input', list);
  options.addEventListener('click', event => {
    const choice = event.target.closest('[data-reference-id]');
    if (!choice) return;
    select.value = choice.dataset.referenceId;
    onChange(); refresh();
    panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus();
  });
  select.addEventListener('change', refresh);
  refresh();
  return { refresh };
}
