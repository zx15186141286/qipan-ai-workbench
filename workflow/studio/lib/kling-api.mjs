import { HttpError, endpointUrl } from './provider.mjs';
import { klingModels } from '../public/kling-models.js';

export function klingBase(endpoint = 'https://api-beijing.klingai.com') {
  const url = new URL(endpointUrl(endpoint));
  if (url.pathname !== '/' || url.search || url.hash) throw new HttpError(400, '可灵服务地址只填写域名，不包含接口路径。');
  return url.origin;
}

export function klingRequest(profile, input) {
  const model = klingModels.find(m => m.id === profile.model);
  if (!model) throw new HttpError(400, '请选择已支持的可灵模型。');
  const duration = Number(input.duration);
  if (!Number.isInteger(duration) || duration < 3 || duration > model.maxDuration) throw new HttpError(400, `${model.name} 时长须为 3 至 ${model.maxDuration} 秒的整数，请调整镜头或项目时长。`);
  const prompt = [input.prompt, input.negativePrompt].filter(Boolean).join('\n');
  if (!prompt || [...prompt].length > 3072) throw new HttpError(400, '可灵提示词须为 1 至 3072 个字符。');
  if (input.video) throw new HttpError(400, '当前可灵入口支持文生视频和首帧图生视频。');
  if (input.image && !/^data:image\/(png|jpeg);base64,/.test(input.image)) throw new HttpError(400, '可灵首帧请使用 PNG 或 JPEG 图片。');
  const aspects = model.textRoute === 'omni-video' ? ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] : ['16:9', '9:16', '1:1'];
  if (!input.image && !aspects.includes(input.aspectRatio)) throw new HttpError(400, `${model.name} 不支持当前画幅。`);
  const resolution = input.resolution || model.resolution;
  if (!model.resolutions.includes(resolution)) throw new HttpError(400, '所选可灵模型不支持该清晰度。');
  const settings = { duration, resolution };
  if (!input.image) settings.aspect_ratio = input.aspectRatio;
  const route = input.image ? 'image-to-video' : model.textRoute;
  const contents = [{ type: 'prompt', text: prompt }];
  if (input.image) contents.push({ type: 'first_frame', url: input.image.replace(/^data:[^;]+;base64,/, '') });
  const body = { ...(route === 'text-to-video' ? { prompt } : { contents }), settings };
  return { url: `${klingBase(profile.endpoint)}/${route}/${model.id}`, body };
}

async function request(profile, key, route, body) {
  if (!key) throw new HttpError(400, '请在 API 配置中保存可灵 API Key。');
  let response;
  try {
    response = await fetch(klingBase(profile.endpoint) + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch { throw new HttpError(502, '可灵请求超时或连接失败；提交可能已被接收，请先核实原任务。'); }
  if (!response.ok) {
    await response.body?.cancel();
    const error = new HttpError(502, `可灵返回 HTTP ${response.status}，请检查 API Key、账号权限及额度。`);
    error.definiteFailure = response.status >= 400 && response.status < 500 && response.status !== 408;
    throw error;
  }
  let size = 0; const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new HttpError(502, '可灵响应超出大小限制。');
    chunks.push(Buffer.from(chunk));
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(502, '可灵返回了无效 JSON，请核实原任务。'); }
  if (data.code !== 0) throw new HttpError(502, '可灵未确认请求成功，请在开放平台核实原任务及账号权限。');
  return data;
}

export async function submitKling(profile, key, input, externalId) {
  const prepared = klingRequest(profile, input);
  prepared.body.options = { external_task_id: externalId };
  return request(profile, key, new URL(prepared.url).pathname, prepared.body);
}

export async function pollKling(profile, key, id) {
  const data = await request(profile, key, `/tasks?task_ids=${encodeURIComponent(id)}`);
  const task = Array.isArray(data.data) && data.data.find(t => String(t.id) === id);
  if (!task) throw new HttpError(502, '可灵未返回对应任务，保留原任务编号后重试查询。');
  const status = { submitted: 'pending', processing: 'pending', succeeded: 'ready', failed: 'failed' }[task.status];
  if (!status) throw new HttpError(502, '可灵返回未知任务状态，请稍后查询。');
  const url = task.outputs?.find(item => item.type === 'video' && item.url)?.url;
  if (status === 'ready' && typeof url !== 'string') throw new HttpError(502, '可灵任务已完成，但未返回视频地址。');
  return { status, url };
}

export async function checkKling(profile, key) {
  await request(profile, key, '/tasks', { limit: 1 });
  return { connected: true, protocol: 'kling-api', tools: klingModels.map(m => m.name) };
}
