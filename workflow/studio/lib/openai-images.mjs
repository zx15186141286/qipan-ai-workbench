import { HttpError, endpointUrl } from './provider.mjs';

export function imageOptions(profile) {
  const size = profile.imageSize || 'auto';
  const quality = profile.imageQuality || 'high';
  if (!['auto', '1024x1024', '1536x1024', '1024x1536', '2048x1152', '1152x2048', '3840x2160', '2160x3840'].includes(size)) throw new HttpError(400, '请选择支持的图片尺寸。');
  if (!['auto', 'low', 'medium', 'high'].includes(quality)) throw new HttpError(400, '请选择支持的图片质量。');
  return { size, quality, output_format: 'png' };
}

export function imageEndpoint(value) {
  const url = new URL(endpointUrl(value));
  if (!url.pathname.endsWith('/images/generations') || url.search) throw new HttpError(400, 'GPT 图片接口地址必须以 /images/generations 结尾，且不含查询参数。');
  return url;
}

export function imageRequest(profile, input) {
  const url = imageEndpoint(profile.endpoint);
  if (!/^gpt-image-[A-Za-z0-9._-]+$/.test(input.model || '')) throw new HttpError(400, '请选择有效的 GPT 图片模型。');
  const payload = { model: input.model, prompt: input.prompt, n: 1, ...imageOptions(profile) };
  if (!input.image) return { url: url.href, body: JSON.stringify(payload), multipart: false };
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.image);
  if (!match) throw new HttpError(400, '参考图必须为 PNG、JPEG 或 WebP 图片。');
  const body = new FormData();
  for (const [key, value] of Object.entries(payload)) body.set(key, String(value));
  const extension = match[1] === 'image/jpeg' ? 'jpg' : match[1].split('/')[1];
  body.append('image[]', new Blob([Buffer.from(match[2], 'base64')], { type: match[1] }), `reference.${extension}`);
  // Derive the edit route from the saved origin so credentials stay with the configured service.
  url.pathname = url.pathname.slice(0, -'generations'.length) + 'edits';
  return { url: url.href, body, multipart: true };
}
