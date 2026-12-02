import { HttpError, endpointUrl } from './provider.mjs';
import { captionsFor } from './workflow.mjs';

export function transcriptCaptions(value) {
  if (!Array.isArray(value) || !value.length) throw new HttpError(502, '转写结果缺少时间戳数组。');
  const captions = captionsFor(value.filter(c => c && (!c.type || ['word', 'spacing'].includes(c.type))).map(c => ({
    text: c.text, startMs: c.startMs ?? Number(c.start) * 1000, endMs: c.endMs ?? Number(c.end) * 1000,
  })).filter(c => c.endMs > c.startMs && String(c.text || '').trim()));
  if (!captions.length) throw new HttpError(502, '转写结果没有有效的文字时间戳，请核实原任务。');
  return captions;
}

export async function runSpeech(profile, key, input) {
  const { ElevenLabsClient } = await import('@elevenlabs/elevenlabs-js');
  const client = new ElevenLabsClient({ baseUrl: endpointUrl(profile.endpoint), apiKey: key, maxRetries: 0, timeoutInSeconds: 150,
    fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) });
  try {
    if (profile.capability === 'voice') {
      if (!profile.voiceId || !profile.model) throw new HttpError(400, '请填写音色 ID 和模型。');
      return { stream: await client.textToSpeech.convert(profile.voiceId, { text: input.prompt, modelId: profile.model }) };
    }
    if (!profile.model) throw new HttpError(400, '请填写转写模型。');
    const match = /^data:([^;]+);base64,(.+)$/.exec(input.audio || '');
    if (!match) throw new HttpError(400, '请选择要转写的音频。');
    const result = await client.speechToText.convert({ file: new Blob([Buffer.from(match[2], 'base64')], { type: match[1] }), modelId: profile.model, timestampsGranularity: 'word' });
    return { captions: transcriptCaptions(result.words) };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, '语音接口请求失败；请检查账户任务后决定是否重新提交。');
  }
}
