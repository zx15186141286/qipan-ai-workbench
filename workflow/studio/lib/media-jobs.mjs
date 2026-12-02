import path from 'node:path';
import { readFile, writeFile, mkdir, stat, copyFile, realpath } from 'node:fs/promises';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { HttpError, endpointUrl, fillTemplate, responseValue } from './provider.mjs';
import { runJimengMcp, callJimengMember } from './jimeng-mcp.mjs';
import { validateMemberInput } from './jimeng-member.mjs';
import { runSpeech, transcriptCaptions } from './speech.mjs';
import { callConnector, connectorIdentity } from './mcp-connectors.mjs';
import { klingRequest, submitKling, pollKling } from './kling-api.mjs';
import { imageRequest } from './openai-images.mjs';
import { mcpGenerationRequest, quoteVidu } from './mcp-generation.mjs';
import { classifyFailure, recoveryFor } from './job-failures.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { estimateCost, quotedCost, costReport, budgetCheck, actualCost } from './costs.mjs';

const viduCost = (profile, input, quote) => quotedCost(profile, input, quote.cost_credits, quote.claw_pass_quote ? '含通行证权益，权益消耗以服务商账单为准' : 'Vidu MCP 实时报价');
async function estimateWithMcp(profile, key, input) {
  if (profile.pricing?.source !== 'mcp' || profile.protocol !== 'vidu-mcp') return estimateCost(profile, input);
  const quote = await quoteVidu(profile, input, (name, args) => callConnector({ ...profile, mcpAdapter: '', mcpTool: name }, key, args, false));
  return { ...viduCost(profile, input, quote), canSubmit: quote.can_submit === true };
}

const maxMedia = 150 * 1024 * 1024;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const kinds = { image: 'image', video: 'video', action: 'video', effects: 'video', music: 'audio', sfx: 'audio', voice: 'audio', transcription: 'captions' };
const text = (value, max = 10000) => typeof value === 'string' ? value.slice(0, max) : '';
const safeId = value => { if (!idPattern.test(value || '')) throw new HttpError(400, 'Invalid identifier.'); return value; };
const now = () => new Date().toISOString();
const kindLabels = { image: '图片', video: '视频', action: '打斗视频', effects: '特效视频', music: '背景音乐', sfx: '音效', voice: '配音', transcription: '字幕' };
const cleanTitle = value => text(value, 160).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
const captionVersion = shot => createHash('sha256').update(JSON.stringify([shot?.captions || [], shot?.captionsJobId || '', shot?.captionsAudioAssetId || '', shot?.subtitle || '', shot?.narration || ''])).digest('hex');

export function detectedFile(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { kind: 'image', ext: '.png', mime: 'image/png' };
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return { kind: 'image', ext: '.jpg', mime: 'image/jpeg' };
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { kind: 'image', ext: '.webp', mime: 'image/webp' };
  if (buffer.toString('ascii', 4, 8) === 'ftyp') return { kind: 'video', ext: '.mp4', mime: 'video/mp4' };
  if (buffer.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))) return { kind: 'video', ext: '.webm', mime: 'video/webm' };
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return { kind: 'audio', ext: '.wav', mime: 'audio/wav' };
  if (buffer.toString('ascii', 0, 4) === 'OggS') return { kind: 'audio', ext: '.ogg', mime: 'audio/ogg' };
  if (buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 255 && (buffer[1] & 0xe0) === 0xe0)) return { kind: 'audio', ext: '.mp3', mime: 'audio/mpeg' };
  throw new HttpError(415, 'Supported media: PNG, JPEG, WebP, MP4, WebM, WAV, MP3 and OGG.');
}

function mediaUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new HttpError(502, 'The media result is not a complete URL.'); }
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new HttpError(502, 'The media URL must use HTTPS, without credentials or fragments.');
  return url.href;
}

function headersFor(profile, key, accept = 'application/json') {
  const headers = { 'Content-Type': 'application/json', Accept: accept };
  if (key) headers[profile.authHeader] = profile.authPrefix + key;
  return headers;
}

async function request(url, options = {}, safeRetry = false) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try { response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(150000) }); }
    catch {
      if (safeRetry && attempt < 2) { await delay(300 * 2 ** attempt); continue; }
      throw new HttpError(502, 'The API request failed or timed out. Its submission may have been accepted; check the provider before creating a new task.');
    }
    if (response.ok) return response;
    await response.body?.cancel();
    const retryAfter = response.headers.get('retry-after');
    const retryMs = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now())) : 0;
    if (safeRetry && attempt < 2 && (response.status >= 500 || response.status === 429) && (!retryAfter || (Number.isFinite(retryMs) && retryMs <= 5000))) { await delay(Math.max(retryMs, 300 * 2 ** attempt)); continue; }
    const error = new HttpError(502, response.status >= 500 ? `服务商接口返回 HTTP ${response.status}（网关或上游服务异常），未取得生成结果。` : `The API returned HTTP ${response.status}. Check the profile and account quota.`);
    error.providerStatus = response.status; error.definiteFailure = response.status >= 400 && response.status < 500 && response.status !== 408; throw error;
  }
}

async function readLimited(response, limit) {
  if (Number(response.headers.get('content-length') || 0) > limit) { await response.body?.cancel(); throw new HttpError(502, 'The API result exceeds the size limit.'); }
  let size = 0; const chunks = [];
  try {
    for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new HttpError(502, 'The API result exceeds the size limit.'); chunks.push(Buffer.from(chunk)); }
  } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'Reading the API result failed.'); }
  return Buffer.concat(chunks);
}

async function readJsonResponse(response, profile) {
  const buffer = await readLimited(response, profile.resultType === 'base64' ? Math.ceil(maxMedia * 4 / 3) + 1024 * 1024 : 2 * 1024 * 1024);
  try { return JSON.parse(buffer.toString('utf8')); } catch { throw new HttpError(502, 'The API did not return valid JSON.'); }
}

function checkMedia(buffer, kind, mime = '') {
  if (!buffer.length || buffer.length > maxMedia) throw new HttpError(415, 'Generated media is empty or exceeds 150 MB.');
  const type = detectedFile(buffer.subarray(0, 32));
  if (type.kind !== kind) throw new HttpError(415, 'Generated file does not match the selected capability.');
  const given = mime.split(';')[0].trim().toLowerCase();
  if (given && !['application/octet-stream', 'binary/octet-stream', type.mime, ...(type.ext === '.wav' ? ['audio/x-wav'] : []), ...(type.ext === '.mp3' ? ['audio/mp3'] : [])].includes(given)) throw new HttpError(415, 'Generated media content does not match its MIME type.');
  return type;
}

export function createMediaJobs({ projectDir, loadProject, saveProject, loadConfig, getKey, locked, atomic, readJson, validateModel = async () => {} }) {
  const active = new Set();
  const busy = new Set();
  const chains = new Set();
  const chainTimers = new Map();
  let closed = false;
  const jobsFile = id => path.join(projectDir(id), 'generation-jobs.json');
  const cacheFile = (id, jobId) => path.join(projectDir(id), 'src', 'generated', safeId(jobId) + '.bin');
  const writeJobs = (id, jobs) => atomic(jobsFile(id), JSON.stringify(jobs, null, 2));
  const readJobs = async id => {
    const jobs = await readJson(jobsFile(id), []);
    if (!Array.isArray(jobs)) throw new HttpError(500, 'The generation task file is invalid.');
    return jobs;
  };
  const publicJob = job => {
    const { snapshot, result, chainProfile, captionBaseline, ...value } = job;
    const failure = job.failure || (job.error ? classifyFailure(new Error(job.error)) : null);
    return { ...value, failure, recovery: recoveryFor({ ...job, failure }), title: job.title || `${kindLabels[job.capability] || '素材'}-${job.id.slice(0, 8)}`, hasResult: Boolean(result), profileName: snapshot.name, model: snapshot.model, kind: kinds[job.capability] };
  };
  const update = (id, jobId, values) => locked(async () => {
    const jobs = await readJobs(id); const index = jobs.findIndex(j => j.id === jobId);
    if (index < 0) throw new HttpError(404, 'Generation task not found.');
    if (values.error && !values.failure) values = { ...values, failure: classifyFailure(new Error(values.error)) };
    if (values.error === '' || (!values.error && ['ready', 'pending', 'imported'].includes(values.status))) values = { ...values, error: '', failure: null };
    jobs[index] = { ...jobs[index], ...values, updatedAt: now() }; await writeJobs(id, jobs); return jobs[index];
  });
  const loadJob = async (id, jobId) => { safeId(jobId); await loadProject(id); const job = (await readJobs(id)).find(j => j.id === jobId && !j.deletedAt); if (!job) throw new HttpError(404, 'Generation task not found.'); return job; };
  const boundKey = profile => locked(async () => {
    const current = (await loadConfig()).profiles.find(p => p.id === profile.id);
    if (!current || ['protocol', 'endpoint', 'authHeader', 'authPrefix', 'mcpScript', 'cliProfile', 'mcpConfig', 'mcpTool', 'mcpPollTool'].some(field => (current[field] || '') !== (profile[field] || ''))) throw new HttpError(400, 'This task belongs to an older API configuration. Restore that configuration or check the task at the original provider.');
    return getKey(profile.id);
  });
  const cache = async (id, job, buffer, mime = '') => {
    if (active.has(job.id)) await update(id, job.id, { phase: 'saving' });
    checkMedia(buffer, kinds[job.capability], mime);
    const filename = cacheFile(id, job.id); await mkdir(path.dirname(filename), { recursive: true }); await writeFile(filename, buffer, { mode: 0o600 });
    return { type: 'file' };
  };
  const extract = async (id, job, data) => {
    if (job.snapshot.protocol === 'openai-images') {
      const image = data?.data?.[0];
      if (typeof image?.b64_json === 'string' && image.b64_json) {
        return extract(id, { ...job, snapshot: { ...job.snapshot, protocol: 'media-json', resultType: 'base64', resultPath: 'data.0.b64_json' } }, data);
      }
      if (typeof image?.url === 'string' && image.url) return { type: 'url', url: mediaUrl(image.url) };
      throw new HttpError(502, 'GPT 图片接口未返回图片数据或下载链接（data[0].b64_json / data[0].url）。请在服务商调用记录中核实结果。');
    }
    const value = responseValue(data, job.snapshot.resultPath);
    if (job.capability === 'transcription') return { type: 'captions', captions: transcriptCaptions(value) };
    if (typeof value !== 'string' || !value) throw new HttpError(502, 'The configured result field is empty or is not a string.');
    if (job.snapshot.resultType === 'local-file') {
      const root = await realpath(path.join(projectDir(id), 'src', 'generated', job.id));
      const filename = await realpath(path.resolve(root, value));
      const relative = path.relative(root, filename);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || (await stat(filename)).size > maxMedia) throw new HttpError(502, 'MCP 输出文件必须位于此任务目录且小于 150 MB。');
      return cache(id, job, await readFile(filename));
    }
    if (job.snapshot.resultType === 'url') return { type: 'url', url: mediaUrl(value) };
    const source = value.startsWith('data:') ? /^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(value) : null;
    if (value.startsWith('data:') && !source) throw new HttpError(502, 'The API returned an invalid base64 data URL.');
    const encoded = (source ? source[2] : value).replace(/[\r\n]/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1 || encoded.length > Math.ceil(maxMedia * 4 / 3) + 4) throw new HttpError(502, 'The API returned invalid or oversized base64 media.');
    return cache(id, job, Buffer.from(encoded, 'base64'), source?.[1]);
  };
  const statusOf = (data, profile) => {
    let value;
    try { value = responseValue(data, profile.statusPath); } catch { return 'pending'; }
    if (profile.failureValues.some(s => String(s) === String(value))) return 'failed';
    if (profile.successValues.some(s => String(s) === String(value))) return 'ready';
    return 'pending';
  };

  async function variablesFor(project, input, profile) {
    const shot = input.shotId ? project.shots.find(s => s.id === input.shotId) : null;
    if (input.shotId && !shot) throw new HttpError(400, 'Shot not found.');
    let image = '';
    if (input.referenceAssetId) {
      const asset = project.assets.find(a => a.id === input.referenceAssetId && a.kind === 'image');
      if (!asset) throw new HttpError(400, 'Choose an existing image asset for the reference.');
      if (!/^assets\/[a-zA-Z0-9_-]+\.(?:png|jpg|jpeg|webp)$/.test(asset.path)) throw new HttpError(400, 'Invalid reference asset path.');
      const directory = await realpath(path.join(projectDir(project.id), 'assets'));
      const filename = await realpath(path.join(projectDir(project.id), asset.path));
      if (path.dirname(filename) !== directory) throw new HttpError(400, 'Invalid reference asset path.');
      const info = await stat(filename); if (info.size > 20 * 1024 * 1024) throw new HttpError(400, 'Reference images must be under 20 MB.');
      const buffer = await readFile(filename); const type = checkMedia(buffer, 'image'); image = `data:${type.mime};base64,${buffer.toString('base64')}`;
    }
    let video = '';
    if (input.sourceVideoAssetId) {
      if (!['video', 'action', 'effects'].includes(profile.capability)) throw new HttpError(400, '当前生成类型不接受源视频。');
      const asset = project.assets.find(a => a.id === input.sourceVideoAssetId && a.kind === 'video');
      if (!asset || !/^assets\/[a-zA-Z0-9_-]+\.(mp4|webm)$/.test(asset.path)) throw new HttpError(400, '请选择已导入的源视频。');
      const directory = await realpath(path.join(projectDir(project.id), 'assets'));
      const filename = await realpath(path.join(projectDir(project.id), asset.path));
      if (path.dirname(filename) !== directory || (await stat(filename)).size > maxMedia) throw new HttpError(400, '源视频路径无效或超过 150 MB。');
      if (profile.protocol !== 'jimeng-member' && (profile.mcpAdapter === 'native' || ['jimeng-mcp', 'kling-local', 'kling-api'].includes(profile.protocol) || !/\{\{video(?:Base64)?\}\}/.test(JSON.stringify(profile.requestTemplate)))) throw new HttpError(400, '当前接口未接入参考视频。请使用支持视频参考的接口，并在请求模板中传入 {{video}} 或 {{videoBase64}}。');
      const bytes = await readFile(filename); const type = checkMedia(bytes, 'video');
      video = `data:${type.mime};base64,${bytes.toString('base64')}`;
    }
    const mode = input.inputMode || 'prompt';
    if (!['prompt', 'image'].includes(mode)) throw new HttpError(400, '请选择提示词或图片生成方式。');
    if (mode === 'image' && !image) throw new HttpError(400, '图片生成方式需要上传或选择图片。');
    if (image && profile.mcpAdapter !== 'native' && !['jimeng-mcp', 'jimeng-member', 'kling-local', 'kling-api', 'openai-images'].includes(profile.protocol) && !JSON.stringify(profile.requestTemplate).includes('{{image}}') && !JSON.stringify(profile.requestTemplate).includes('{{imageBase64}}')) throw new HttpError(400, '此接口模板未传递参考图片。请在 API 请求 JSON 中按供应商字段加入 {{image}}（Data URL）或 {{imageBase64}}（纯 Base64）。');
    const prompt = text(input.prompt, 100000).trim() || (mode === 'image' ? (profile.capability === 'image' ? '以输入图片为依据生成画面，保持主体、风格与构图一致。' : '以输入图片为首帧生成视频，保持主体一致，动作自然连贯。') : '');
    if (!prompt) throw new HttpError(400, 'Enter a generation prompt.');
    let audio = '';
    if (profile.capability === 'transcription') {
      const asset = project.assets.find(a => a.id === input.audioAssetId && a.kind === 'audio' && a.shotId === shot?.id);
      if (!asset || !/^assets\/[a-zA-Z0-9_-]+\.(mp3|wav|ogg)$/.test(asset.path)) throw new HttpError(400, '请选择当前镜头的音频。');
      const filename = await realpath(path.join(projectDir(project.id), asset.path));
      const root = await realpath(projectDir(project.id));
      const relative = path.relative(root, filename);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new HttpError(400, 'Invalid audio asset path.');
      if ((await stat(filename)).size > 20 * 1024 * 1024) throw new HttpError(400, '转写音频上限为 20 MB。');
      const bytes = await readFile(filename); const type = checkMedia(bytes, 'audio');
      audio = `data:${type.mime};base64,${bytes.toString('base64')}`;
    }
    const duration = input.duration === undefined || input.duration === '' ? shot?.duration ?? project.brief.duration : Number(input.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 600) throw new HttpError(400, '生成时长须为 0 至 600 秒之间的有效数字。');
    return { model: profile.model, prompt, duration, aspectRatio: project.brief.aspectRatio, image, imageBase64: image.replace(/^data:[^;]+;base64,/, ''), video, videoBase64: video.replace(/^data:[^;]+;base64,/, ''), audio, negativePrompt: shot?.negativePrompt || '', jobId: '' };
  }

  async function submit(id, input, { background = false, parentJobId = '' } = {}) {
    const operationId = safeId(input.operationId);
    const existing = await locked(async () => (await readJobs(id)).find(j => j.operationId === operationId));
    if (existing) return publicJob(existing);
    const project = await loadProject(id); const capability = input.capability;
    if (!Object.hasOwn(kinds, capability)) throw new HttpError(400, 'Choose an image, video, action, effects, music, voice or sound-effects capability.');
    const { profile, key } = await locked(async () => {
      const config = await loadConfig();
      const profile = config.profiles.find(p => p.id === (input.profileId || config.activeProfiles[capability]) && p.capability === capability);
      return { profile, key: profile ? await getKey(profile.id) : '' };
    });
    if (!profile) throw new HttpError(400, 'Choose an API profile for this capability.');
    let chainProfile;
    if (input.autoTranscribe) {
      if (capability !== 'voice' || !project.shots.some(s => s.id === input.shotId)) throw new HttpError(400, '自动字幕需要关联镜头的配音。');
      const config = await loadConfig();
      chainProfile = config.profiles.find(p => p.id === (input.transcriptionProfileId || config.activeProfiles.transcription) && p.capability === 'transcription');
      if (!chainProfile) throw new HttpError(400, '请先配置并选择语音转写接口，再启用自动字幕。');
      endpointUrl(chainProfile.endpoint);
      if (chainProfile.protocol === 'transcription-json' && !JSON.stringify(chainProfile.requestTemplate).includes('{{audio}}')) throw new HttpError(400, '转写请求 JSON 需要包含 {{audio}} 音频字段。');
      if (chainProfile.protocol === 'elevenlabs' && !chainProfile.model) throw new HttpError(400, '请填写转写模型。');
      await validateModel(chainProfile, chainProfile.model);
    }
    if (input.model !== undefined && (typeof input.model !== 'string' || input.model.length > 200 || /[\r\n\0]/.test(input.model))) throw new HttpError(400, '请输入有效的模型 ID。');
    await validateModel(profile, input.model?.trim() || profile.model);
    if (input.model?.trim() && input.model.trim() !== profile.model) {
      if (!['jimeng-mcp', 'jimeng-member', 'kling-local', 'kling-api'].includes(profile.protocol) && !JSON.stringify(profile.requestTemplate).includes('{{model}}')) throw new HttpError(400, '当前接口未配置 {{model}}，不能切换模型。');
      profile.model = input.model.trim();
    }
    const isMcp = ['jimeng-mcp', 'jimeng-member', 'hailuo-mcp', 'vidu-mcp', 'kling-local'].includes(profile.protocol);
    if (!isMcp) endpointUrl(profile.endpoint);
    if (!isMcp && profile.protocol !== 'kling-api' && profile.async && !profile.pollEndpoint) throw new HttpError(400, 'Enter the complete poll URL before submitting an asynchronous task.');
    if (!isMcp && profile.protocol !== 'kling-api' && profile.async && new URL(profile.pollEndpoint.replaceAll('{{jobId}}', 'sample-job')).origin !== new URL(profile.endpoint).origin) throw new HttpError(400, 'Submission and poll URLs must use the same origin to protect API credentials.');
    if (['hailuo-mcp', 'vidu-mcp'].includes(profile.protocol) && (!profile.mcpTool || (profile.async && !profile.mcpPollTool))) throw new HttpError(400, '请填写 MCP 提交和查询工具名称。');
    if (!isMcp && !key && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(profile.endpoint).hostname)) throw new HttpError(400, 'This API profile has no saved key.');
    const variables = await variablesFor(project, input, profile);
    const gptImageRequest = profile.protocol === 'openai-images' ? imageRequest(profile, variables) : null;
    if (profile.mcpAdapter === 'native') mcpGenerationRequest(profile, variables);
    if (profile.protocol === 'kling-api') {
      if (!key) throw new HttpError(400, '请在 API 配置中保存可灵 API Key。');
      klingRequest(profile, variables);
    }
    let memberAccount;
    const validateMembership = async () => {
      const status = await callJimengMember(profile, 'member_status');
      if (!status.loggedIn) throw new HttpError(400, '请先在模型选择处登录即梦账号。');
      const catalog = await callJimengMember(profile, 'member_models');
      Object.assign(variables, validateMemberInput(catalog.items || [], variables));
      memberAccount = status.account;
    };
    if (!background && profile.protocol === 'jimeng-member') await validateMembership();
    if (input.title !== undefined && (typeof input.title !== 'string' || input.title.length > 160)) throw new HttpError(400, '素材标题最多 160 个字符。');
    if (key && JSON.stringify({ variables, profile }).includes(key)) throw new HttpError(400, 'Keep credentials in the API key field.');
    const job = { id: randomUUID(), operationId, capability, profileId: profile.id, shotId: input.shotId || '', inputMode: input.inputMode || 'prompt', prompt: variables.prompt, referenceAssetId: input.referenceAssetId || '', duration: variables.duration, aspectRatio: variables.aspectRatio, status: 'submitting', createdAt: now(), updatedAt: now(), snapshot: profile, providerJobId: '', error: '', assetId: '' };
    job.title = cleanTitle(input.title) || `${project.shots.find(s => s.id === job.shotId)?.scene || project.title} · ${kindLabels[capability]} · ${job.id.slice(0, 8)}`.slice(0, 160);
    job.phase = 'preparing';
    job.sourceVideoAssetId = input.sourceVideoAssetId || '';
    job.audioAssetId = input.audioAssetId || '';
    if (parentJobId) job.parentJobId = parentJobId;
    if (chainProfile) {
      job.chainProfile = chainProfile;
      job.captionBaseline = captionVersion(project.shots.find(s => s.id === job.shotId));
      job.captionChain = { profileId: chainProfile.id, status: 'waiting_voice', error: '', childJobId: '' };
    }
    if (['hailuo-mcp', 'vidu-mcp', 'kling-local'].includes(profile.protocol)) job.connectionIdentity = await connectorIdentity(profile, key);
    const estimate = await estimateWithMcp(profile, key, variables);
    const reserved = await locked(async () => {
      const jobs = await readJobs(id); const duplicate = jobs.find(j => j.operationId === operationId); if (duplicate) return duplicate;
      if (jobs.length >= 1000) throw new HttpError(400, 'This project already has 1000 generation tasks.');
      job.cost = { estimate, ...(chainProfile ? { followup: estimateCost(chainProfile, { model: chainProfile.model, prompt: '', duration: variables.duration }) } : {}) };
      if (chainProfile?.pricing?.unit === 'character') throw new HttpError(400, '自动字幕转写不支持按识别结果字符数预估，请配置按次或按秒单价。');
      const check = budgetCheck(await loadProject(id), jobs, [job.cost.estimate, ...(job.cost.followup ? [job.cost.followup] : [])], { parentJobId });
      // Member preparation only obtains a draft quote; the paid approval checks its budget later.
      if (!check.allowed && !(profile.protocol === 'jimeng-member' && profile.pricing?.source === 'mcp')) throw new HttpError(409, check.reason);
      jobs.unshift(job); await writeJobs(id, jobs); active.add(job.id); return job;
    });
    if (reserved.id !== job.id) return publicJob(reserved);
    const execute = async () => {
    try {
      if (profile.protocol === 'jimeng-member') {
        if (!memberAccount) await validateMembership();
        job.member = { canvasId: randomUUID(), submitId: randomUUID(), nodeId: 'node_' + [...randomBytes(10)].map(n => '0123456789abcdefghjkmnpqrstvwxyz'[n & 31]).join(''), updateId: randomUUID(), uploadId: randomUUID(), ...(variables.video ? { videoUploadId: randomUUID() } : {}), accountId: memberAccount.userId };
        await update(id, job.id, { member: job.member, phase: 'quoting' });
      } else await update(id, job.id, { phase: 'generating' });
      if (gptImageRequest) {
        const headers = headersFor(profile, key);
        if (gptImageRequest.multipart) delete headers['Content-Type'];
        const response = await request(gptImageRequest.url, { method: 'POST', headers, body: gptImageRequest.body });
        const data = await readJsonResponse(response, profile);
        return publicJob(await update(id, job.id, { status: 'ready', result: await extract(id, job, data) }));
      }
      if (profile.protocol === 'kling-api') {
        const data = await submitKling(profile, key, variables, job.id);
        const providerId = data.data?.id;
        if (typeof providerId !== 'string' || !providerId || providerId.length > 500 || providerId.includes(key)) throw new HttpError(502, '可灵未返回有效任务编号，请在开放平台核实原任务。');
        job.providerJobId = providerId;
        return publicJob(await update(id, job.id, { providerJobId: providerId, status: 'pending' }));
      }
      if (profile.protocol === 'jimeng-member') {
        const { imageBase64, videoBase64, ...memberInput } = variables;
        const prepared = await callJimengMember(profile, 'member_prepare_video', { ...memberInput, ...job.member, title: job.title }, path.join(projectDir(id), 'src', 'generated', job.id));
        if (profile.pricing?.source === 'mcp') job.cost.estimate = quotedCost(profile, variables, prepared.credits, '即梦画布积分报价');
        return publicJob(await update(id, job.id, { status: 'awaiting_approval', cost: job.cost, member: { ...job.member, credits: prepared.credits, canvasUrl: prepared.canvasUrl } }));
      }
      if (['hailuo-mcp', 'vidu-mcp', 'kling-local'].includes(profile.protocol)) {
        const args = profile.protocol === 'kling-local' || profile.mcpAdapter === 'native' ? variables : fillTemplate(profile.requestTemplate, variables);
        const beforeGenerate = profile.protocol === 'vidu-mcp' && profile.pricing?.source === 'mcp' ? async quote => {
          const fresh = viduCost(profile, variables, quote);
          await locked(async () => {
            const jobs = await readJobs(id);
            const check = budgetCheck(await loadProject(id), jobs.filter(j => j.id !== job.id), [fresh]);
            if (!check.allowed) throw new HttpError(409, check.reason);
            job.cost.estimate = fresh;
            jobs.find(j => j.id === job.id).cost = job.cost;
            await writeJobs(id, jobs);
          });
        } : undefined;
        const data = await callConnector(profile, key, args, false, path.join(projectDir(id), 'src', 'generated', job.id), beforeGenerate);
        if (!profile.async) return publicJob(await update(id, job.id, { status: 'ready', result: await extract(id, job, data) }));
        const providerId = responseValue(data, profile.jobIdPath);
        if (!['string', 'number'].includes(typeof providerId) || !String(providerId) || String(providerId).length > 500) throw new HttpError(502, 'MCP 未返回有效任务编号。');
        job.providerJobId = String(providerId);
        const saved = await update(id, job.id, { providerJobId: job.providerJobId, status: 'pending' });
        return publicJob(saved);
      }
      if (profile.protocol === 'elevenlabs') {
        const output = await runSpeech(profile, key, variables);
        const result = output.captions ? { type: 'captions', captions: output.captions } : await cache(id, job, await readLimited(new Response(output.stream), maxMedia));
        return publicJob(await update(id, job.id, { status: 'ready', result }));
      }
      if (isMcp) {
        const media = await runJimengMcp({ profile, apiKey: key, input: variables, outputRoot: path.join(projectDir(id), 'src', 'generated', job.id) });
        const result = await cache(id, job, media.buffer, media.mime);
        return publicJob(await update(id, job.id, { status: 'ready', result }));
      }
      const response = await request(profile.endpoint, { method: 'POST', headers: headersFor(profile, key, profile.protocol === 'media-binary' ? '*/*' : 'application/json'), body: JSON.stringify(fillTemplate(profile.requestTemplate, variables)) });
      if (profile.protocol === 'media-binary') {
        const result = await cache(id, job, await readLimited(response, maxMedia), response.headers.get('content-type') || '');
        return publicJob(await update(id, job.id, { status: 'ready', result }));
      }
      const data = await readJsonResponse(response, profile);
      if (!profile.async) return publicJob(await update(id, job.id, { status: 'ready', result: await extract(id, job, data) }));
      const providerId = responseValue(data, profile.jobIdPath);
      if (!['string', 'number'].includes(typeof providerId) || !String(providerId) || String(providerId).length > 500 || (key && String(providerId).includes(key))) throw new HttpError(502, 'The response does not contain a valid provider task ID.');
      job.providerJobId = String(providerId);
      const status = statusOf(data, profile);
      const values = { providerJobId: job.providerJobId, status, error: status === 'failed' ? 'The provider reported that generation failed.' : '' };
      if (status === 'ready') values.result = await extract(id, job, data);
      return publicJob(await update(id, job.id, values));
    } catch (error) {
      if (error.definiteFailure) await update(id, job.id, { cost: { ...job.cost, released: true, followup: null } });
      return publicJob(await update(id, job.id, { status: error.definiteFailure || error.status === 400 ? 'failed' : 'uncertain', failure: classifyFailure(error, 'submit'), error: error instanceof HttpError ? error.message : 'The generation response could not be saved. Check the provider before creating a new task.', ...(job.providerJobId ? { providerJobId: job.providerJobId } : {}) }));
    } finally { active.delete(job.id); }
    };
    const finish = async () => { const result = await execute(); scheduleChain(id, job.parentJobId || job.id); return result; };
    if (!background) return finish();
    // The persisted job owns execution, independently of the originating HTTP connection.
    void finish().catch(() => {});
    return publicJob(job);
  }

  async function list(id) {
    await loadProject(id);
    const result = await locked(async () => {
      const jobs = await readJobs(id); let changed = false;
      for (const job of jobs) if (job.status === 'submitting' && !active.has(job.id)) { job.status = 'uncertain'; job.error = 'The application stopped during submission. Check the provider before creating a new task.'; job.failure = classifyFailure(new Error(job.error)); job.updatedAt = now(); changed = true; }
      if (changed) await writeJobs(id, jobs);
      return jobs.filter(job => !job.deletedAt).map(publicJob);
    });
    for (const job of result) if (job.captionChain && !['done', 'attention'].includes(job.captionChain.status)) scheduleChain(id, job.id);
    return result;
  }

  async function poll(id, jobId, { background = false } = {}) {
    const job = await loadJob(id, jobId);
    if ((job.status === 'ready' && job.failure?.stage !== 'import') || job.status === 'imported' || job.status === 'failed') return publicJob(job);
    if (!job.providerJobId || !job.snapshot.async) throw new HttpError(400, 'This task has no provider ID to query. Check it in the provider account.');
    if (busy.has(job.id) || active.has(job.id)) {
      if (background) return publicJob(job);
      throw new HttpError(409, 'This task is already being processed.');
    }
    busy.add(job.id);
    const execute = async () => {
    try {
      const profile = job.snapshot; const key = await boundKey(profile);
      if (profile.protocol === 'kling-api') {
        const result = await pollKling(profile, key, job.providerJobId);
        const values = { status: result.status, error: result.status === 'failed' ? '可灵生成失败，请在开放平台查看任务详情。' : '' };
        if (result.status === 'ready') values.result = await extract(id, job, result);
        return publicJob(await update(id, job.id, values));
      }
      if (profile.protocol === 'jimeng-member') {
        const directory = path.join(projectDir(id), 'src', 'generated', job.id);
        const result = await callJimengMember(profile, 'member_video_status', job.member, directory);
        const values = { status: result.status, error: result.status === 'failed' ? '即梦生成失败，请在官方画布查看详情。' : '', member: { ...job.member, resourceId: result.resourceId || '' } };
        if (result.status === 'ready') {
          const root = await realpath(directory); const filename = await realpath(result.file);
          if (path.dirname(filename) !== root || (await stat(filename)).size > maxMedia) throw new HttpError(502, '即梦结果路径或文件大小无效。');
          values.result = await cache(id, job, await readFile(filename));
        }
        return publicJob(await update(id, job.id, values));
      }
      if (['hailuo-mcp', 'vidu-mcp', 'kling-local'].includes(profile.protocol)) {
        if (await connectorIdentity(profile, key) !== job.connectionIdentity) throw new HttpError(400, 'MCP 配置已变化，请恢复原配置再查询旧任务。');
        const variables = { jobId: job.providerJobId, model: profile.model, prompt: job.prompt, duration: job.duration, aspectRatio: job.aspectRatio, imageMode: Boolean(job.referenceAssetId) };
        const args = profile.protocol === 'kling-local' || profile.mcpAdapter === 'native' ? variables : fillTemplate(profile.pollTemplate, variables);
        const data = await callConnector(profile, key, args, true, path.join(projectDir(id), 'src', 'generated', job.id));
        const status = statusOf(data, profile);
        const values = { status, error: status === 'failed' ? 'MCP 服务报告生成失败。' : '' };
        if (status === 'ready') values.result = await extract(id, job, data);
        return publicJob(await update(id, job.id, values));
      }
      const endpoint = endpointUrl(profile.pollEndpoint.replaceAll('{{jobId}}', encodeURIComponent(job.providerJobId)));
      if (new URL(endpoint).origin !== new URL(profile.endpoint).origin) throw new HttpError(400, 'Poll credentials cannot be sent to a different origin.');
      const variables = { model: profile.model, prompt: job.prompt, duration: job.duration, aspectRatio: job.aspectRatio, jobId: job.providerJobId, image: '' };
      const response = await request(endpoint, { method: profile.pollMethod, headers: headersFor(profile, key), ...(profile.pollMethod === 'POST' ? { body: JSON.stringify(fillTemplate(profile.pollTemplate, variables)) } : {}) }, true);
      const data = await readJsonResponse(response, profile); const status = statusOf(data, profile);
      const values = { status, error: status === 'failed' ? 'The provider reported that generation failed.' : '' };
      if (status === 'ready') values.result = await extract(id, job, data);
      return publicJob(await update(id, job.id, values));
    } catch (error) {
      return publicJob(await update(id, job.id, { failure: classifyFailure(error, job.failure?.stage === 'import' ? 'import' : 'query'), lastQueryAt: now(), error: error instanceof HttpError ? error.message : 'The task query failed. You can query it again.' }));
    } finally { busy.delete(job.id); }
    };
    const finish = async () => { const result = await execute(); scheduleChain(id, job.parentJobId || job.id); return result; };
    if (!background) return finish();
    void finish().catch(() => {});
    return publicJob(job);
  }

  async function adopt(id, jobId, { automatic = false } = {}) {
    let job = await loadJob(id, jobId);
    if (job.status === 'imported') {
      const project = await loadProject(id);
      if (project.assets.some(asset => asset.sourceJobId === job.id)) return { job: publicJob(job), project };
    }
    if (!['ready', 'imported'].includes(job.status) || !job.result) throw new HttpError(400, 'Wait for a ready result before importing it.');
    if (busy.has(job.id)) throw new HttpError(409, 'This task is already being processed.');
    busy.add(job.id);
    try {
      if (job.result.type === 'captions') {
        const project = await locked(async () => {
          const current = await loadProject(id);
          if (current.appliedCaptionJobIds?.includes(job.id)) return current;
          const shot = current.shots.find(s => s.id === job.shotId);
          if (!shot) throw new HttpError(400, '原镜头已删除，字幕结果已保留。');
          const endMs = Math.max(...job.result.captions.map(c => c.endMs));
          if (endMs > shot.duration * 1000) throw new HttpError(400, `转写字幕结束于 ${(endMs / 1000).toFixed(2)} 秒，超出镜头 ${shot.duration} 秒；请调整镜头时长后再采用。`);
          if (automatic && job.parentJobId) {
            const jobs = await readJobs(id);
            const parent = jobs.find(j => j.id === job.parentJobId);
            const latest = jobs.find(j => j.capability === 'voice' && j.shotId === job.shotId && j.captionChain && !j.deletedAt);
            if (!parent || latest?.id !== parent.id || captionVersion(shot) !== parent.captionBaseline) throw new HttpError(409, '镜头字幕已编辑或已有更新的配音任务；转写结果已保留，请核对后手动采用。');
          }
          const next = { ...current, appliedCaptionJobIds: [...(current.appliedCaptionJobIds || []), job.id], shots: current.shots.map(s => s === shot ? { ...s, captions: job.result.captions, captionsJobId: job.id, captionsAudioAssetId: job.audioAssetId || '' } : s), revision: current.revision + 1, updatedAt: now(), reviews: { ...current.reviews, assets: false } };
          await saveProject(next); return next;
        });
        const updated = await update(id, job.id, { status: 'imported', error: '' });
        return { project, job: publicJob(updated) };
      }
      let buffer;
      const cached = await stat(cacheFile(id, job.id)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (job.result.type === 'url' && !cached) {
        const url = mediaUrl(job.result.url); const headers = { Accept: '*/*' };
        if (job.snapshot.downloadAuth) {
          if (new URL(url).origin !== new URL(job.snapshot.endpoint).origin) throw new HttpError(400, 'Authenticated downloads must use the same origin as the API.');
          const key = await boundKey(job.snapshot); if (key) headers[job.snapshot.authHeader] = job.snapshot.authPrefix + key;
        }
        const response = await request(url, { headers }, true);
        buffer = await readLimited(response, maxMedia); checkMedia(buffer, kinds[job.capability], response.headers.get('content-type') || '');
        await cache(id, job, buffer);
      } else {
        const info = await stat(cacheFile(id, job.id)); if (info.size > maxMedia) throw new HttpError(415, 'The generated file exceeds 150 MB.');
        buffer = await readFile(cacheFile(id, job.id));
      }
      const type = checkMedia(buffer, kinds[job.capability]);
      const result = await locked(async () => {
        const current = await loadProject(id);
        let asset = current.assets.find(a => a.sourceJobId === job.id);
        let project = current;
        if (!asset) {
          const assetId = randomUUID(); const relative = `assets/${assetId}${type.ext}`;
          await copyFile(cacheFile(id, job.id), path.join(projectDir(id), relative));
          asset = { id: assetId, name: job.title || `${job.capability}-${job.shotId || 'project'}-${job.id.slice(0, 8)}${type.ext}`, title: job.title || '', createdAt: now(), kind: type.kind, shotId: current.shots.some(s => s.id === job.shotId) ? job.shotId : '', path: relative, url: `/media/${id}/${assetId}`, size: buffer.length, sourceJobId: job.id, capability: job.capability };
          project = { ...current, assets: [...current.assets, asset], reviews: { ...current.reviews, assets: false }, revision: current.revision + 1, updatedAt: now() }; await saveProject(project);
        }
        const jobs = await readJobs(id); const index = jobs.findIndex(j => j.id === job.id); job = { ...jobs[index], status: 'imported', assetId: asset.id, error: '', failure: null, updatedAt: now() }; jobs[index] = job; await writeJobs(id, jobs);
        return { job: publicJob(job), project };
      });
      return result;
    } catch (error) {
      await update(id, job.id, { failure: classifyFailure(error, 'import'), error: error instanceof HttpError ? error.message : '素材下载或保存失败，可恢复原任务。' });
      throw error;
    } finally { busy.delete(job.id); scheduleChain(id, job.parentJobId || job.id); }
  }

  function scheduleChain(id, jobId) {
    if (closed || chainTimers.has(jobId) || chains.has(jobId)) return;
    const timer = setTimeout(() => {
      chainTimers.delete(jobId);
      void continueChain(id, jobId).catch(() => {});
    }, 500);
    timer.unref(); chainTimers.set(jobId, timer);
  }

  async function continueChain(id, jobId, { resume = false } = {}) {
    if (closed || chains.has(jobId)) return;
    chains.add(jobId);
    let repeat = false;
    try {
      let parent = await loadJob(id, jobId);
      if (!parent.captionChain || parent.captionChain.status === 'done' || (!resume && parent.captionChain.status === 'attention')) return;
      const setChain = async values => { parent = await update(id, jobId, { captionChain: { ...parent.captionChain, ...values } }); };
      try {
        if (busy.has(jobId) || active.has(jobId)) { repeat = true; return; }
        if (parent.status === 'submitting') { repeat = true; return; }
        if (parent.status === 'pending' && !parent.error) { await poll(id, jobId); repeat = true; return; }
        if (!['ready', 'imported'].includes(parent.status)) throw new HttpError(409, '配音尚未取得结果，请先恢复或核实原配音任务。');
        if (parent.status === 'ready') await adopt(id, jobId);
        parent = await loadJob(id, jobId);
        let child = (await readJobs(id)).find(j => j.operationId === `captions-${jobId}`);
        if (!child) {
          const currentProfile = (await loadConfig()).profiles.find(p => p.id === parent.chainProfile.id);
          if (JSON.stringify(currentProfile) !== JSON.stringify(parent.chainProfile)) throw new HttpError(409, '转写接口配置已变化，请恢复原配置后继续。配音已保留。');
          await setChain({ status: 'transcribing', error: '' });
          await submit(id, { operationId: `captions-${jobId}`, capability: 'transcription', profileId: parent.chainProfile.id, shotId: parent.shotId, audioAssetId: parent.assetId, prompt: '转写为原文字幕', title: `${parent.title.slice(0, 150)} · 字幕` }, { background: true, parentJobId: jobId });
          child = (await readJobs(id)).find(j => j.operationId === `captions-${jobId}`);
        }
        await setChain({ childJobId: child.id, status: 'transcribing', error: '' });
        if (child.deletedAt) throw new HttpError(409, '字幕任务记录已删除；不会重新提交计费任务。');
        if (busy.has(child.id) || active.has(child.id)) { repeat = true; return; }
        if (child.status === 'submitting') { repeat = true; return; }
        if (child.status === 'pending' && !child.error) { await poll(id, child.id); repeat = true; return; }
        if (child.status === 'ready') await adopt(id, child.id, { automatic: true });
        else if (child.status !== 'imported') throw new HttpError(409, '字幕任务需要处理，请在对应字幕任务中恢复或核实结果。配音已保留。');
        await setChain({ status: 'done', error: '' });
      } catch (error) {
        await setChain({ status: 'attention', error: error instanceof HttpError ? error.message : '字幕串联未完成，请恢复原任务。' });
      }
    } finally {
      chains.delete(jobId);
      if (repeat && !closed) {
        const timer = setTimeout(() => { chainTimers.delete(jobId); void continueChain(id, jobId).catch(() => {}); }, 3000);
        timer.unref(); chainTimers.set(jobId, timer);
      }
    }
  }

  async function resumeCaptions(id, jobId) {
    const parent = await loadJob(id, jobId);
    if (!parent.captionChain) throw new HttpError(400, '该配音任务未启用自动字幕。');
    await continueChain(id, jobId, { resume: true });
    return { job: publicJob(await loadJob(id, jobId)), project: await loadProject(id) };
  }

  async function approve(id, jobId, input, { background = false } = {}) {
    const job = await loadJob(id, jobId);
    if (job.snapshot.protocol !== 'jimeng-member' || job.status !== 'awaiting_approval') throw new HttpError(409, '此任务不在待批准状态；已提交的任务只能查询。');
    const ceiling = input.creditCeiling;
    if (!Number.isSafeInteger(ceiling) || ceiling < job.member.credits) throw new HttpError(400, '批准的积分上限不足。');
    if (busy.has(job.id)) throw new HttpError(409, '任务正在处理。');
    busy.add(job.id); active.add(job.id);
    let accepted;
    try {
      await boundKey(job.snapshot);
      await locked(async () => {
        if (job.snapshot.pricing?.source === 'mcp') job.cost = { ...job.cost, estimate: quotedCost(job.snapshot, { model: job.snapshot.model }, ceiling, '即梦批准积分上限，实付待核对') };
        const jobs = await readJobs(id);
        const check = budgetCheck(await loadProject(id), jobs.filter(j => j.id !== jobId), [job.cost?.estimate || estimateCost(job.snapshot, job)]);
        if (!check.allowed) throw new HttpError(409, check.reason);
        // Reserve the approved ceiling in the same transaction as the budget check.
        const saved = jobs.find(j => j.id === job.id);
        Object.assign(saved, { status: 'submitting', cost: job.cost, phase: 'generating', providerJobId: job.member.submitId, approvedCredits: ceiling, updatedAt: now() });
        await writeJobs(id, jobs); accepted = saved;
      });
    } catch (error) { busy.delete(job.id); active.delete(job.id); throw error; }
    const execute = async () => {
    try {
      const result = await callJimengMember(job.snapshot, 'member_submit_video', { ...job.member, creditCeiling: ceiling });
      const state = String(result.state).toLowerCase();
      return publicJob(await update(id, job.id, { status: state === 'accepted' ? 'pending' : state === 'rejected' ? 'failed' : 'uncertain', error: state === 'accepted' ? '' : '请在即梦画布核实任务状态。' }));
    } catch (error) {
      return publicJob(await update(id, job.id, { status: 'uncertain', error: error instanceof HttpError ? error.message : '提交状态未知，请查询原任务。' }));
    } finally { busy.delete(job.id); active.delete(job.id); }
    };
    if (!background) return execute();
    void execute().catch(() => {});
    return publicJob(accepted);
  }

  async function remove(id, jobId) {
    safeId(jobId);
    return locked(async () => {
      await loadProject(id);
      const jobs = await readJobs(id);
      const job = jobs.find(item => item.id === jobId);
      if (!job) throw new HttpError(404, 'Generation task not found.');
      if (job.deletedAt) return { removed: true };
      if (active.has(jobId) || busy.has(jobId) || chains.has(jobId) || ['submitting', 'pending'].includes(job.status) || (job.captionChain && !['done', 'attention'].includes(job.captionChain.status))) throw new HttpError(409, '任务正在处理，请等待结束后再删除。');
      // Keep the operation identity and media so deletion cannot cause a duplicate paid submission.
      job.deletedAt = now();
      await writeJobs(id, jobs);
      return { removed: true };
    });
  }

  async function estimate(id, input) {
      const project = await loadProject(id), config = await loadConfig();
      const profile = config.profiles.find(p => p.id === (input.profileId || config.activeProfiles[input.capability]) && p.capability === input.capability);
      if (!profile) throw new HttpError(400, '请先选择当前能力的接口配置。');
      const shot = project.shots.find(s => s.id === input.shotId);
      const duration = input.duration === undefined || input.duration === '' ? shot?.duration ?? project.brief.duration : Number(input.duration);
      const estimates = [await estimateWithMcp(profile, await getKey(profile.id), { model: input.model?.trim() || profile.model, prompt: text(input.prompt, 100000).trim(), duration, aspectRatio: project.brief.aspectRatio, image: input.inputMode === 'image' ? true : '', video: input.inputMode === 'video' ? true : '' })];
      if (input.autoTranscribe) {
        const stt = config.profiles.find(p => p.id === (input.transcriptionProfileId || config.activeProfiles.transcription) && p.capability === 'transcription');
        if (!stt) throw new HttpError(400, '请先配置字幕转写接口。');
        if (stt.pricing?.unit === 'character') throw new HttpError(400, '自动字幕请配置按次或按秒单价。');
        estimates.push(estimateCost(stt, { model: stt.model, duration }));
      }
      return locked(async () => {
      const { report, ...check } = budgetCheck(await loadProject(id), await readJobs(id), estimates);
      if (estimates[0].canSubmit === false) { check.allowed = false; check.reason = 'MCP 报价已取得，但当前余额或套餐权益不足以提交。'; }
      if (profile.protocol === 'jimeng-member' && profile.pricing?.source === 'mcp') { check.allowed = true; check.reason = '创建草稿后取得积分报价；批准生成前核对预算。'; }
      return { ...check, estimates, budget: report.budget, currency: report.currency, committed: report.committed, remaining: report.remaining, unknown: report.unknown, foreign: report.foreign };
    });
  }

  const costs = async id => costReport(await loadProject(id), await readJobs(id));
  async function reconcile(id, jobId, input) {
    return locked(async () => {
      const project = await loadProject(id), jobs = await readJobs(id);
      const job = jobs.find(j => j.id === safeId(jobId));
      if (!job) throw new HttpError(404, 'Generation task not found.');
      if (active.has(jobId) || busy.has(jobId) || chains.has(jobId) || ['submitting', 'pending', 'awaiting_approval'].includes(job.status)) throw new HttpError(409, '任务正在处理，请等待结果后核对费用。');
      if (input.updatedAt !== (job.cost?.actual?.updatedAt || job.updatedAt)) throw new HttpError(409, '费用记录已更新，请重新打开核对窗口。');
      job.cost = { ...job.cost, actual: actualCost(input) };
      await writeJobs(id, jobs);
      return costReport(project, jobs);
    });
  }

  const close = () => { closed = true; for (const timer of chainTimers.values()) clearTimeout(timer); chainTimers.clear(); };
  return { submit, list, poll, adopt, approve, remove, resumeCaptions, close, estimate, costs, reconcile };
}
