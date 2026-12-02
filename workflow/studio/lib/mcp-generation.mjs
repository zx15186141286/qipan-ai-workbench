import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { HttpError } from './provider.mjs';
import { mcpModels } from '../public/mcp-models.js';

export const managedMcp = profile => ['hailuo-mcp', 'vidu-mcp'].includes(profile.protocol);

export function mcpGenerationRequest(profile, input) {
  const model = mcpModels(profile).find(m => m.id === input.model);
  const image = Boolean(input.image);
  const video = ['video', 'action', 'effects'].includes(profile.capability);
  if (!model && !(profile.protocol === 'hailuo-mcp' && profile.capability === 'voice' && input.model)) throw new HttpError(400, '请选择当前 MCP 已支持的模型。');
  if (input.video) throw new HttpError(400, '当前 MCP 入口支持提示词和参考图片，暂不支持源视频。');
  if (image && !model?.reference) throw new HttpError(400, '此模型不支持参考图片，请切换模型或取消参考图。');
  if (video && !image && !model.text) throw new HttpError(400, '此模型需要参考图片，请选择图片生成或切换文生视频模型。');
  const duration = Number(input.duration);
  if (video) {
    const valid = profile.protocol === 'hailuo-mcp' ? (model.id.startsWith('MiniMax-') ? [6, 10] : [6]).includes(duration) : Number.isInteger(duration) && duration >= model.minDuration && duration <= model.maxDuration;
    if (!valid) throw new HttpError(400, profile.protocol === 'hailuo-mcp' ? '海螺视频请选择 6 或 10 秒；01 系列仅支持 6 秒。' : `${model.name} 时长须为 ${model.minDuration} 至 ${model.maxDuration} 秒的整数。`);
  }
  if (profile.protocol === 'hailuo-mcp') {
    if (profile.capability === 'voice') return { tool: 'text_to_audio', args: { model: input.model, text: input.prompt, voice_id: profile.voiceId || 'female-shaonv', format: 'mp3' } };
    if (video) return { tool: 'generate_video', args: { model: input.model, prompt: input.prompt, ...(image ? { first_frame_image: input.image } : {}), ...(model.id.startsWith('MiniMax-') ? { duration, resolution: '768P' } : {}), async_mode: true } };
    return { tool: image ? 'image_edit' : 'text_to_image', args: { model: input.model, prompt: input.prompt, aspect_ratio: input.aspectRatio, n: 1, ...(image ? { images: [input.image] } : {}) } };
  }
  if (!['16:9', '9:16', '1:1', '4:3', '3:4'].includes(input.aspectRatio)) throw new HttpError(400, '当前 Vidu 入口支持 16:9、9:16、1:1、4:3 或 3:4 画幅。');
  const type = video ? image ? model.imageType : 'text2video' : image ? 'reference2image' : 'text2image';
  const args = { type, model_version: input.model, text: input.prompt, aspect_ratio: input.aspectRatio, resolution: '1080p', sample_count: 1 };
  if (profile.scheduleMode) args.schedule_mode = profile.scheduleMode;
  if (video) {
    args.duration = duration;
    args.codec = 'h264';
    if (['3.1', '3.2', '3.2_a'].includes(input.model) && image) args.transition = 'pro';
  }
  return { tool: 'generate', args };
}

export function decodeMcpResult(result) {
  if (result.isError) throw new HttpError(502, 'MCP 工具返回错误，请核实服务商账号与原任务。');
  if (result.structuredContent) return result.structuredContent;
  const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  try { return JSON.parse(text); } catch { return { text }; }
}

function viduData(result) {
  if (result.ok !== true || !result.data || typeof result.data !== 'object') throw new HttpError(502, 'Vidu 未确认操作成功，请核实账号权限与任务记录。');
  return result.data;
}

export async function quoteVidu(profile, input, call) {
  const prepared = mcpGenerationRequest(profile, input);
  return viduData(await call('quote_generation', prepared.args));
}
function providerId(value) {
  if (typeof value !== 'string' || !/^\d{1,80}$/.test(value)) throw new HttpError(502, 'MCP 未返回有效任务编号。');
  return value;
}
function signedMediaUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new HttpError(502, 'MCP 返回了无效的素材地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new HttpError(502, 'MCP 素材地址必须使用 HTTPS 且不能包含用户凭据。');
  return url.href;
}

export async function hailuoResult(result, outputRoot, capability, poll = false) {
  // MiniMax MCP returns English TextContent, not structured result JSON.
  const message = result.text || '';
  if (poll && /^Video generation FAILED for task_id:/.test(message)) return { status: 'failed' };
  if (poll && /^Video generation task is still processing:/.test(message)) return { status: 'pending' };
  const match = /^Success\. Video generation task submitted: Task ID: (\d+)\./.exec(message);
  if (match) return { id: match[1], status: 'pending' };
  if (!/^Success\./.test(message)) throw new HttpError(502, '海螺未返回成功结果，请核实 API Key、额度及原任务。');
  const extension = capability === 'image' ? /\.(png|jpe?g|webp)$/i : capability === 'voice' ? /\.mp3$/i : /\.mp4$/i;
  const files = (await readdir(outputRoot, { withFileTypes: true })).filter(f => f.isFile() && extension.test(f.name));
  if (files.length !== 1) throw new HttpError(502, '海螺返回成功，但任务目录中未找到唯一生成文件。');
  return { status: 'ready', file: path.join(outputRoot, files[0].name) };
}

export async function uploadViduImage(call, image, fetcher = fetch) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match) throw new HttpError(400, 'Vidu 参考图必须是 PNG、JPEG 或 WebP。');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new HttpError(400, '参考图须小于 20 MB。');
  const prepared = viduData(await call('prepare_upload', { kind: 'image', size_bytes: bytes.length }));
  const uploadId = providerId(prepared.upload_id);
  const url = signedMediaUrl(prepared.put_url);
  const response = await fetcher(url, { method: 'PUT', headers: prepared.headers || {}, body: bytes, redirect: 'error', signal: AbortSignal.timeout(60000) });
  const etag = response.headers.get('etag');
  await response.body?.cancel();
  if (!response.ok || !etag) throw new HttpError(502, 'Vidu 参考图上传未完成，未提交生成任务。');
  viduData(await call('complete_upload', { upload_id: uploadId, etag, kind: 'image' }));
  for (let i = 0; i < 25; i++) {
    const data = viduData(await call('get_upload_status', { upload_id: uploadId }));
    if (data.state === 'ready') {
      if (typeof data.uri !== 'string' || !data.uri.startsWith('ssupload:')) throw new HttpError(502, 'Vidu 上传结果缺少素材 URI。');
      return data.uri;
    }
    if (['failed', 'expired'].includes(data.state)) throw new HttpError(400, 'Vidu 参考图审核失败或已过期，未提交生成任务。');
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new HttpError(502, 'Vidu 参考图仍在处理，未提交生成任务。');
}

export async function runMcpGeneration(profile, input, poll, outputRoot, call, fetcher = fetch, beforeGenerate) {
  if (profile.protocol === 'hailuo-mcp') {
    const prepared = poll ? { tool: 'query_video_generation', args: { task_id: input.jobId } } : mcpGenerationRequest(profile, input);
    const data = await call(prepared.tool, { ...prepared.args, output_directory: outputRoot });
    return hailuoResult(data, outputRoot, profile.capability, poll);
  }
  if (poll) {
    const data = viduData(await call('get_task', { id: input.jobId }));
    if (['failed', 'canceled', 'cancelled'].includes(data.state)) return { status: 'failed' };
    if (data.state !== 'success') return { status: 'pending' };
    const id = providerId(data.creations?.[0]?.id);
    const download = viduData(await call('get_download_info', { id }));
    if (typeof download.creation?.download_uri !== 'string') throw new HttpError(502, 'Vidu 作品缺少下载地址，请重新查询原任务。');
    return { status: 'ready', url: signedMediaUrl(download.creation.download_uri) };
  }
  const prepared = mcpGenerationRequest(profile, input);
  try {
    if (input.image) prepared.args.images = [await uploadViduImage(call, input.image, fetcher)];
    const quote = viduData(await call('quote_generation', prepared.args));
    if (quote.can_submit !== true) throw new HttpError(400, `Vidu 当前无法提交：所需积分 ${quote.cost_credits ?? '未知'}，可用积分 ${quote.current_credits ?? '未知'}。请检查余额或套餐权益。`);
    await beforeGenerate?.(quote);
  } catch (error) { error.definiteFailure = true; throw error; }
  const submitted = viduData(await call('generate', prepared.args));
  return { id: providerId(submitted.id), status: 'pending' };
}
