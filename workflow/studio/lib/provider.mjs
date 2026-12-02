export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function endpointUrl(value, allowBlank = false) {
  if (!value && allowBlank) return '';
  let url;
  try { url = new URL(value); } catch { throw new HttpError(400, 'API endpoint must be a complete URL.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new HttpError(400, 'API requires HTTPS (HTTP is allowed only on localhost).');
  if (url.username || url.password || url.hash) throw new HttpError(400, 'API URL cannot contain credentials or a fragment.');
  for (const key of url.searchParams.keys()) {
    if (/key|token|secret|password|auth/i.test(key)) throw new HttpError(400, 'Put API credentials in the API key field, not in the URL.');
  }
  return url.href;
}

export function fillTemplate(value, variables) {
  if (typeof value === 'string') {
    const entire = /^\{\{(model|prompt|duration|aspectRatio|image|imageBase64|video|videoBase64|jobId|audio|negativePrompt)\}\}$/.exec(value);
    if (entire) return variables[entire[1]] ?? '';
    return value.replace(/\{\{(model|prompt|duration|aspectRatio|image|imageBase64|video|videoBase64|jobId|audio|negativePrompt)\}\}/g, (_, key) => String(variables[key] ?? ''));
  }
  if (Array.isArray(value)) return value.map(item => fillTemplate(item, variables));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillTemplate(item, variables)]));
  return value;
}

export function responseValue(value, path) {
  if (!path) return value;
  for (const key of path.split('.')) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) || value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new HttpError(502, 'The response field was not found. Check responsePath.');
    value = value[key];
  }
  return value;
}

export async function callProvider(profile, key, prompt) {
  const endpoint = endpointUrl(profile.endpoint);
  if (!profile.model.trim()) throw new HttpError(400, 'Enter a model name before calling the API.');
  const url = new URL(endpoint);
  if (!key && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new HttpError(400, 'This API profile has no saved key.');
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (key) headers[profile.authHeader] = profile.authPrefix + key;
  const payload = fillTemplate(profile.requestTemplate, { model: profile.model, prompt });
  if (profile.protocol === 'chat-completions' && payload && typeof payload === 'object') payload.stream = false;
  let response;
  try {
    response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(90000) });
  } catch { throw new HttpError(502, 'The API request failed or timed out. Check the URL, protocol and network.'); }
  if (!response.ok) { await response.body?.cancel(); throw new HttpError(502, `The API returned HTTP ${response.status}. Check the profile and account quota.`); }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new HttpError(502, 'The API response is too large.');
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'Reading the API response failed.'); }
  let parsed;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(502, 'The API did not return valid JSON.'); }
  const content = responseValue(parsed, profile.responsePath);
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  if (!text?.trim()) throw new HttpError(502, 'The API returned an empty result.');
  return key ? text.split(key).join('[REDACTED]') : text;
}

export function promptsFor(project) {
  const brief = JSON.stringify(project.brief, null, 2);
  const script = `You are a video screenwriter. Write a concise Chinese shooting script for this brief. Use the requested duration, audience, aspect ratio and style. Do not invent finished assets or API results. Return the script only.\nTitle: ${project.title}\nBrief:\n${brief}`;
  const storyboard = `You are a video storyboard director. Return only JSON with a top-level shots array. Produce exactly ${project.brief.shotCount} shots. Each shot must contain: id, scene, duration (seconds, positive), narration, visual, action, camera, transition, imagePrompt, videoPrompt, soundPrompt, status ("todo"). Include scene, spoken words, visual description, subtitle text (subtitle), intended asset paths (assetPaths, empty array if unknown). The sum of durations must be exactly ${project.brief.duration} seconds. Start/end times will be calculated by the workbench. Keep character and visual continuity. Prompts should be ready to paste into image/video/audio tools. Do not invent generated assets.\nTitle: ${project.title}\nBrief:\n${brief}\nApproved script:\n${project.script}`;
  return { script, storyboard, images: project.shots.map(s => ({ id: s.id, prompt: s.imagePrompt })), videos: project.shots.map(s => ({ id: s.id, prompt: s.videoPrompt })), audio: project.shots.map(s => ({ id: s.id, prompt: s.soundPrompt })) };
}
