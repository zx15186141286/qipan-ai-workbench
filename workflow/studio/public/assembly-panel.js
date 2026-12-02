import { assemblyDraft, audioRole } from './assembly.js';

export function createAssemblyPanel(ctx) {
  const { state, $, $$, esc, icon, button, field, api, saveProject, showModal, modalError, render, toast, lockEditing, setModalBusy } = ctx;
  const captionLabel = entry => ({ timed: `时间戳字幕 · ${entry.captions.length} 条${entry.captionsAudioAssetId && entry.captionsAudioAssetId !== entry.voiceId ? ' · 与所选配音不匹配' : ''}`, draft: '分镜草稿字幕', none: '无字幕' })[entry.captionMode];
  function view() {
    const p = state.project, selection = p.assembly || assemblyDraft(p);
    const name = id => p.assets.find(a => a.id === id)?.name || '无';
    let from = 0;
    return `<div class="section-head"><h3>成片采用清单</h3><div class="actions"><span class="badge ${p.assembly ? 'green' : 'amber'}">${p.assembly ? '已固定版本' : '待确认'}</span>${button('pipeline-assembly', '选择素材', 'list-checks')}${p.assembly ? button('pipeline-unlock-assembly', '解除清单', 'unlock', 'quiet small') : ''}</div></div><div class="timeline">${p.shots.map((shot, i) => {
      const chosen = selection.shots.find(s => s.shotId === shot.id);
      const asset = p.assets.find(a => a.id === chosen?.visualId);
      const start = from; from += Number(shot.duration);
      return `<div class="timeline-row"><div class="timeline-thumb">${asset ? asset.kind === 'image' ? `<img src="${esc(asset.url)}" alt="${esc(asset.name)}">` : `<video src="${esc(asset.url)}" muted preload="metadata"></video>` : icon('image-off')}</div><div class="timeline-detail"><strong>${i + 1} · ${esc(shot.scene || shot.id)}</strong><span class="small-text muted">${start.toFixed(2)}–${from.toFixed(2)} 秒</span><span class="small-text ${asset ? '' : 'job-error'}">画面：${esc(asset?.name || '未选择')}</span><span class="small-text muted">配音：${esc(name(chosen?.voiceId))} · 音效：${esc(name(chosen?.sfxId))}</span><span class="small-text muted">${chosen ? captionLabel(chosen) : '字幕未选择'}</span></div></div>`;
    }).join('')}</div><dl class="facts gap-top"><div><dt>BGM</dt><dd>${esc(name(selection.bgmId))}</dd></div><div><dt>项目配音</dt><dd>${esc(name(selection.narrationId))}</dd></div></dl>`;
  }
  async function edit() {
    await saveProject();
    const p = state.project;
    const draft = structuredClone(p.assembly || assemblyDraft(p));
    const choices = (shotId, kind, role) => p.assets.filter(a => (a.shotId || '') === shotId && (kind === 'visual' ? ['image', 'video'].includes(a.kind) : a.kind === kind) && (!role || audioRole(a) === role)).map(a => [a.id, a.name]);
    const select = (label, key, value, options, required = false) => field(label, key, value, { select: [[ '', required ? '请选择画面' : '无' ], ...options], required });
    showModal('成片采用清单', `<form id="assembly-form"><div class="fields">${select('背景音乐', 'bgmId', draft.bgmId, choices('', 'audio', 'music'))}${select('项目配音', 'narrationId', draft.narrationId, choices('', 'audio', 'voice'))}</div>${p.shots.map((shot, i) => {
      const chosen = draft.shots.find(s => s.shotId === shot.id);
      const modes = [...(p.assembly ? [['saved', `保留已采用：${captionLabel(chosen)}`]] : []), ...(shot.captions?.length ? [['timed', `当前时间戳字幕 · ${shot.captions.length} 条`]] : []), ['draft', '当前分镜草稿'], ['none', '无字幕']];
      return `<fieldset class="assembly-shot band" data-assembly-shot="${esc(shot.id)}"><legend>${i + 1} · ${esc(shot.scene || shot.id)}</legend><div class="fields">${select('画面', `visual-${i}`, chosen.visualId, choices(shot.id, 'visual'), true)}${select('配音', `voice-${i}`, chosen.voiceId, choices(shot.id, 'audio', 'voice'))}${select('音效', `sfx-${i}`, chosen.sfxId, choices(shot.id, 'audio', 'sfx'))}${field('字幕来源', `caption-${i}`, p.assembly ? 'saved' : chosen.captionMode, { select: modes })}</div></fieldset>`;
    }).join('')}</form>`, `${button('close-modal', '取消', '', 'quiet')}<button class="primary" form="assembly-form" type="submit">${icon('check')}保存采用清单</button>`, true);
    $('#assembly-form').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.target);
      draft.bgmId = data.get('bgmId'); draft.narrationId = data.get('narrationId');
      draft.shots = p.shots.map((shot, i) => {
        const mode = data.get(`caption-${i}`);
        const previous = draft.shots.find(s => s.shotId === shot.id);
        return { ...previous, visualId: data.get(`visual-${i}`), voiceId: data.get(`voice-${i}`), sfxId: data.get(`sfx-${i}`), ...(mode === 'saved' ? {} : { captionMode: mode, captions: mode === 'timed' ? structuredClone(shot.captions || []) : [], captionsAudioAssetId: mode === 'timed' ? shot.captionsAudioAssetId || '' : '', captionText: mode === 'draft' ? shot.subtitle || shot.narration || '' : '' }) };
      });
      const submit = $('button[form="assembly-form"]'); submit.disabled = true; setModalBusy(true); lockEditing(true);
      try {
        if (state.project?.id !== p.id) throw new Error('项目已切换，请重新打开采用清单。');
        state.project = await api(`/api/projects/${p.id}`, { method: 'PUT', body: { ...p, assembly: draft } });
        state.dirty = false; $('#modal').close(); render(); toast('采用清单已保存');
      } catch (error) { modalError(error); }
      finally { submit.disabled = false; setModalBusy(false); lockEditing(false); }
    });
  }
  return { view, edit };
}
