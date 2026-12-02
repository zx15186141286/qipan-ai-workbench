import { skillTask } from './skill-library.js';
import { memberReferenceMode } from './jimeng-capabilities.js';
import { attachSkillPicker } from './skill-picker.js';
import { attachModelPicker } from './model-picker.js';
import { mcpModels } from './mcp-models.js';
import { attachReferencePicker } from './reference-picker.js';
import { attachEstimate } from './cost-ui.js';

export async function visualGeneration(ctx, requested, retryJob = null, editSource = null) {
  const { state, $, esc, field, button, icon, icons, api, projectUrl, saveProject, showModal, modalError, render, toast, lockEditing, setModalBusy, refreshJobs, getJobs, copy, setDirty } = ctx;
  await saveProject();
  const isVideo = requested !== 'image';
  let capability = requested;
  let mode = editSource || retryJob?.inputMode === 'image' ? 'image' : 'prompt';
  let method = 'api';
  let uploaded = false;
  let referenceSelected = false;
  const referencePickers = [];
  const shots = state.project.shots;
  const operationId = crypto.randomUUID();
  const profiles = () => state.config.profiles.filter(p => p.capability === capability);
  const initialShot = shots[0];
  const promptFor = shot => shot?.[isVideo ? 'videoPrompt' : 'firstFramePrompt'] || shot?.[isVideo ? 'videoPrompt' : 'imagePrompt'] || shot?.visual || '';
  showModal(isVideo ? '生成视频' : '生成图片', `<form id="visual-generation-form"><div class="segmented" role="group" aria-label="生成方式"><label><input type="radio" name="inputMode" value="prompt" checked>提示词生成</label><label><input type="radio" name="inputMode" value="image">图片生成</label></div><div class="fields">${field('素材标题', 'title', `${isVideo ? '视频' : '图片'} · ${new Date().toLocaleString('zh-CN', { hour12: false })}`, { full: true })}${field('制作途径', 'method', 'api', { select: [['api', 'API / MCP 生成'], ['skill', 'Skill 协作任务']] })}${field('关联镜头', 'shotId', initialShot?.id || '', { select: [['', '项目公共素材'], ...shots.map((s, i) => [s.id, s.scene || `镜头${i + 1}`])] })}${isVideo ? field('制作目标', 'capability', capability, { select: [['video', '视频'], ['action', '打斗镜头'], ['effects', '特效镜头']] }) : ''}<div id="visual-provider" class="field full"></div><div id="visual-skill" class="field full" hidden>${field('选用 Skill', 'skillId', '', { select: [['', '请选择 Skill'], ...(state.skillLibrary?.skills || []).map(s => [s.id, s.name])] })}<p id="selected-skill-description" class="small-text muted"></p></div>${field('参考图片', 'referenceAssetId', (isVideo ? initialShot?.firstFrameAssetId : initialShot?.subjectAssetId) || '', { full: true, select: [['', '无参考图片'], ...state.project.assets.filter(a => a.kind === 'image').map(a => [a.id, a.name])] })}<div class="field full"><label for="visual-reference-file">上传图片 · PNG / JPEG / WebP · 最大 20 MB</label><input id="visual-reference-file" type="file" accept="image/png,image/jpeg,image/webp"></div><div id="visual-reference-preview" class="field full reference-preview" hidden></div>${field('生成提示词', 'prompt', promptFor(initialShot), { full: true, textarea: true, rows: 5 })}<div class="field full notice" id="reference-compatibility" hidden></div></div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button type="submit" form="visual-generation-form" id="submit-visual" class="primary">${icon('sparkles')}提交生成</button>`, true);
  const form = $('#visual-generation-form');
  if (isVideo) $('.fields', form).insertAdjacentHTML('beforeend', field('生成时长 · 秒', 'duration', retryJob?.duration || initialShot?.duration || state.project.brief.duration, { type: 'number' }));
  if (isVideo) Object.assign($('[name="duration"]', form), { min: '1', max: '600', step: '1' });
  if (retryJob?.status === 'uncertain') form.insertAdjacentHTML('afterbegin', '<p class="notice">原任务结果待核实，可能已扣费。再次提交会创建新任务，请先核实服务商调用记录。</p>');
  $('[name="title"]', form).maxLength = 160;
  if (isVideo) $('#visual-reference-preview').insertAdjacentHTML('afterend', `${field('参考视频', 'sourceVideoAssetId', '', { full: true, select: [['', '无参考视频'], ...state.project.assets.filter(a => a.kind === 'video').map(a => [a.id, a.name])] })}<div class="field full"><label for="visual-source-video">上传参考视频 · MP4 / WebM · 最大 150 MB</label><input id="visual-source-video" type="file" accept="video/mp4,video/webm"></div><div id="visual-video-preview" class="field full reference-preview" hidden></div>`);
  if (retryJob) {
    for (const key of ['title', 'prompt', 'shotId', 'referenceAssetId', 'sourceVideoAssetId']) {
      const control = $(`[name="${key}"]`, form);
      if (!control) continue;
      const value = retryJob[key] || '';
      if (control.tagName === 'SELECT' && value && ![...control.options].some(option => option.value === value)) {
        const option = new Option('原关联项已删除，请重新选择', value); option.disabled = true; control.add(option);
      }
      control.value = value;
    }
    $(`[name="inputMode"][value="${mode}"]`, form).checked = true;
  }
  if (editSource) {
    const asset = editSource.asset;
    $('[name="title"]', form).value = `${asset.title || asset.name} · 修改`.slice(0, 160);
    $('[name="shotId"]', form).value = asset.shotId || '';
    $('[name="referenceAssetId"]', form).value = asset.id;
    $('[name="prompt"]', form).value = '';
    $('[name="prompt"]', form).placeholder = '例如：保留人物和服装，将背景改为雪景';
    $('[name="inputMode"][value="image"]', form).checked = true;
    uploaded = true;
  }
  const ref = $('[name="referenceAssetId"]', form);
  const prompt = $('[name="prompt"]', form);
  const submit = $('#submit-visual');
  const skillPicker = attachSkillPicker({ form, state, $, esc, icon, api, isVideo, onSelect: skill => {
    const select = $('[name="skillId"]', form);
    if (skill && ![...select.options].some(option => option.value === skill.id)) select.add(new Option(skill.name, skill.id));
    select.value = skill?.id || '';
    method = skill ? 'skill' : 'api'; $('[name="method"]', form).value = method; update();
  } });
  function updateProfiles() {
    attachModelPicker({ host: $('#visual-provider'), state, capability, esc, icon, setDirty, onChange: update, initialSelection: editSource?.selection || (retryJob?.capability === capability ? { profileId: retryJob.profileId, model: retryJob.model || '' } : undefined) });
  }
  function supportsReference(profile) {
    return profile && (profile.mcpAdapter === 'native' || ['jimeng-mcp', 'jimeng-member', 'kling-local', 'kling-api', 'openai-images'].includes(profile.protocol) || /\{\{image(?:Base64)?\}\}/.test(JSON.stringify(profile.requestTemplate)));
  }
  function update() {
    const selected = profiles().find(p => p.id === $('[name="profileId"]', form)?.value);
    const selectedModel = selected?.mcpAdapter === 'native' ? mcpModels(selected).find(m => m.id === $('[name="model"]', form)?.value) : null;
    const asset = state.project.assets.find(a => a.id === ref.value);
    const sourceVideo = $('[name="sourceVideoAssetId"]', form)?.value;
    const memberModel = selected?.protocol === 'jimeng-member' ? state.jimengMembership?.[selected.id]?.models?.find(m => m.model === $('[name="model"]', form)?.value) : null;
    const videoSupported = selected?.protocol === 'jimeng-member'
      ? Boolean(memberReferenceMode(memberModel, { image: ref.value, video: sourceVideo }))
      : selected && selected.mcpAdapter !== 'native' && !['jimeng-mcp', 'kling-local', 'kling-api'].includes(selected.protocol) && /\{\{video(?:Base64)?\}\}/.test(JSON.stringify(selected.requestTemplate));
    const warning = $('#reference-compatibility');
    const missingImage = ref.value && !supportsReference(selected);
    const missingVideo = sourceVideo && !videoSupported;
    const missingAsset = (ref.value && !asset) || (sourceVideo && !state.project.assets.some(a => a.id === sourceVideo && a.kind === 'video'));
    const shotId = $('[name="shotId"]', form).value;
    const missingShot = shotId && !shots.some(s => s.id === shotId);
    const incompatibleModel = selectedModel && ((ref.value && !selectedModel.reference) || (isVideo && !ref.value && !selectedModel.text));
    warning.hidden = method !== 'api' || (!missingImage && !missingVideo);
    warning.textContent = missingImage ? '当前接口尚未接入参考图片。请切换支持图片参考的接口，或移除参考图片。' : '当前接口尚未接入参考视频。请切换支持视频参考的接口、改用 Skill 协作，或移除参考视频。';
    if (missingVideo && selected?.protocol === 'jimeng-member') warning.textContent = memberModel ? '所选即梦模型不支持当前参考素材组合，请切换支持参考视频的模型或移除参考素材。' : '请刷新即梦账号与模型，选择支持参考视频的模型。';
    if (missingAsset || missingShot) { warning.hidden = false; warning.textContent = '原任务的参考素材或镜头已删除，请重新选择或取消关联后提交。'; }
    if (incompatibleModel && method === 'api') { warning.hidden = false; warning.textContent = ref.value ? '所选模型不支持参考图片，请切换模型或取消参考图。' : '所选模型需要参考图片，请上传图片或切换文生视频模型。'; }
    $('#visual-provider').hidden = method !== 'api'; $('#visual-skill').hidden = method !== 'skill';
    const customModel = $('#visual-provider-custom');
    if (customModel) customModel.required = method === 'api' && !$('#visual-provider-custom-wrap').hidden;
    referencePickers.forEach(picker => picker.refresh());
    ref.required = false; prompt.required = mode === 'prompt';
    $(`label[for="${prompt.id}"]`, form).textContent = mode === 'image' ? '补充要求 · 可选' : '生成提示词';
    submit.disabled = Boolean(missingAsset || missingShot || (method === 'api' && (!selected || missingImage || missingVideo || incompatibleModel)));
    submit.textContent = method === 'api' ? selected?.protocol === 'jimeng-member' ? '准备视频并获取报价' : '提交生成' : '生成协作任务';
    const skill = state.skillLibrary?.skills.find(s => s.id === $('[name="skillId"]', form).value);
    skillPicker.select(skill);
    $('#selected-skill-description').textContent = skill?.description || '';
  }
  updateProfiles(); update(); icons();
  form.querySelectorAll('[name="inputMode"]').forEach(el => el.addEventListener('change', () => { mode = el.value; update(); }));
  $('[name="method"]', form).addEventListener('change', event => { method = event.target.value; update(); });
  $('[name="capability"]', form)?.addEventListener('change', event => { capability = event.target.value; updateProfiles(); update(); });
  $('[name="skillId"]', form).addEventListener('change', update);
  ref.addEventListener('change', () => { referenceSelected = true; update(); });
  $('[name="sourceVideoAssetId"]', form)?.addEventListener('change', update);
  $('[name="shotId"]', form).addEventListener('change', event => { const shot = shots.find(s => s.id === event.target.value); prompt.value = promptFor(shot); if (!uploaded && !referenceSelected) ref.value = (isVideo ? shot?.firstFrameAssetId : shot?.subjectAssetId) || ''; update(); });
  async function upload(event, kind = 'image') {
    const file = event.target.files[0]; if (!file) return;
    setModalBusy(true); lockEditing(true);
    try {
      await saveProject(); lockEditing(true);
      if (file.size > (kind === 'image' ? 20 : 150) * 1024 * 1024) throw new Error(kind === 'image' ? '参考图片不能超过 20 MB。' : '参考视频不能超过 150 MB。');
      const before = new Set(state.project.assets.map(a => a.id));
      const query = new URLSearchParams({ kind, name: file.name, shotId: $('[name="shotId"]', form).value });
      state.project = await api(projectUrl(`/assets?${query}`), { method: 'POST', body: file, raw: true, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
      const asset = state.project.assets.find(a => !before.has(a.id));
      const select = kind === 'image' ? ref : $('[name="sourceVideoAssetId"]', form);
      select.add(new Option(asset.name, asset.id)); select.value = asset.id; uploaded = true; update(); toast('素材已导入');
    } catch (error) { modalError(error); } finally { event.target.value = ''; setModalBusy(false); lockEditing(false); update(); }
  }
  $('#visual-reference-file').addEventListener('change', event => upload(event));
  $('#visual-source-video')?.addEventListener('change', event => upload(event, 'video'));
  for (const kind of isVideo ? ['image', 'video'] : ['image']) {
    referencePickers.push(attachReferencePicker({ form, state, esc, icon, kind,
      select: kind === 'image' ? ref : $('[name="sourceVideoAssetId"]', form),
      fileInput: $(kind === 'image' ? '#visual-reference-file' : '#visual-source-video'),
      preview: $(kind === 'image' ? '#visual-reference-preview' : '#visual-video-preview'),
      onChange: () => { if (kind === 'image') referenceSelected = true; update(); },
    }));
  }
  icons();
  $('#modal').addEventListener('close', () => { if (uploaded) render(); }, { once: true });
  attachEstimate({ form, api, projectId: state.project.id, esc, input: () => ({ ...Object.fromEntries(new FormData(form)), capability, method }) });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if (mode === 'image' && !data.referenceAssetId) { modalError('请上传或选择一张图片。'); return; }
    if (mode === 'prompt' && !data.prompt.trim()) { modalError('请填写生成提示词。'); return; }
    if (method === 'skill') {
      const skill = state.skillLibrary?.skills.find(s => s.id === data.skillId);
      if (!skill) { modalError('请先在 Skill 库中导入并选择技能。'); return; }
      const task = skillTask(skill, state.project, { ...data, capability });
      showModal('Skill 协作任务 · 待执行', `<pre>${esc(task)}</pre>`, button('close-modal', '关闭', 'x') + '<button id="copy-skill-task" class="primary">复制任务</button>', true);
      $('#copy-skill-task').addEventListener('click', () => copy(task));
      return;
    }
    submit.disabled = true; submit.textContent = '正在建立后台任务…'; setModalBusy(true); lockEditing(true);
    try {
      await saveProject(); lockEditing(true);
      const result = await api(projectUrl('/jobs'), { method: 'POST', body: { ...data, inputMode: mode, capability, operationId }, headers: { Prefer: 'respond-async' } });
      $('#modal').close(); await refreshJobs(); if (result.job.status === 'awaiting_approval') state.view = 'jobs'; render(); toast(result.job.status === 'awaiting_approval' ? '报价已准备，请确认积分后生成' : '任务已转入后台，可继续创作');
    } catch (error) {
      modalError(error); await refreshJobs().catch(() => {});
      if (getJobs().some(j => j.operationId === operationId)) { $('#modal').close(); render(); toast('任务已记录，请核实状态后继续', true); }
    } finally { setModalBusy(false); lockEditing(false); update(); icons(); }
  });
}
