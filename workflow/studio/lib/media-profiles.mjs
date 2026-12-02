import { randomUUID } from 'node:crypto';
import { HttpError, endpointUrl } from './provider.mjs';
import { validateJimengScript } from './jimeng-mcp.mjs';
import { connectorProtocols } from './mcp-connectors.mjs';
import { klingBase } from './kling-api.mjs';
import { klingModels } from '../public/kling-models.js';
import { imageEndpoint, imageOptions } from './openai-images.mjs';
import { mcpModels } from '../public/mcp-models.js';
import { pricingFor } from './costs.mjs';

// Audio narration and transcription are separate from BGM/SFX so each stage
// can point at its own replaceable provider profile.
export const capabilities = ['text', 'image', 'video', 'action', 'effects', 'music', 'sfx', 'voice', 'transcription'];
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const text = (value, max = 10000) => typeof value === 'string' ? value.slice(0, max) : '';
const defaultText = { model: '{{model}}', messages: [{ role: 'user', content: '{{prompt}}' }], stream: false };
const defaultMedia = { model: '{{model}}', prompt: '{{prompt}}' };

function jsonTemplate(value, fallback, name) {
  let result = value ?? fallback;
  if (typeof result === 'string') { try { result = JSON.parse(result); } catch { throw new HttpError(400, `${name} must be valid JSON.`); } }
  if (!result || typeof result !== 'object' || Array.isArray(result) || JSON.stringify(result).length > 100000) throw new HttpError(400, `${name} must be a JSON object under 100 KB.`);
  if (/"(?:api[_-]?key|authorization|access[_-]?token|secret|password)"\s*:/i.test(JSON.stringify(result))) throw new HttpError(400, 'Keep credentials in the API key field; request templates cannot contain credential fields.');
  return result;
}

function fieldPath(value, fallback) {
  const result = value === undefined ? fallback : text(value, 200);
  if (result && (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(result) || result.split('.').some(key => ['__proto__', 'prototype', 'constructor'].includes(key)))) throw new HttpError(400, 'Use a safe dot-separated response field path.');
  return result;
}

export function profilesFor(input) {
  if (!Array.isArray(input) || input.length > 50) throw new HttpError(400, 'At most 50 API profiles are allowed.');
  const ids = new Set();
  return input.map(profile => {
    if (!profile || typeof profile !== 'object') throw new HttpError(400, 'Invalid API profile.');
    const id = profile.id || randomUUID();
    if (!idPattern.test(id) || ids.has(id)) throw new HttpError(400, 'API profile identifiers must be valid and unique.');
    ids.add(id);
    const capability = profile.capability ?? 'text';
    if (!capabilities.includes(capability)) throw new HttpError(400, 'Unknown API capability.');
    const protocol = profile.protocol ?? (capability === 'text' ? 'chat-completions' : capability === 'transcription' ? 'transcription-json' : 'media-json');
    const protocols = capability === 'text' ? ['chat-completions', 'custom-json'] : capability === 'transcription' ? ['transcription-json', 'elevenlabs'] : ['media-json', 'media-binary', ...(capability === 'voice' ? ['elevenlabs'] : []), ...(capability === 'image' || capability === 'video' ? ['jimeng-mcp'] : []), ...connectorProtocols];
    if (capability === 'video') protocols.push('jimeng-member');
    if (capability === 'image') protocols.push('openai-images');
    if (['video', 'action', 'effects'].includes(capability)) protocols.push('kling-api');
    if (!protocols.includes(protocol) || (protocol === 'jimeng-mcp' && capability !== 'image')) throw new HttpError(400, 'The API protocol does not match its capability.');
    const endpoint = endpointUrl(text(profile.endpoint, 3000), true);
    const authHeader = text(profile.authHeader || 'Authorization', 100);
    const authPrefix = profile.authPrefix === undefined ? 'Bearer ' : text(profile.authPrefix, 100);
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(authHeader) || /^(host|cookie|content-length|content-type|connection|transfer-encoding|origin)$/i.test(authHeader) || /[\r\n]/.test(authPrefix)) throw new HttpError(400, 'Invalid API authentication header.');
    const result = { id, name: text(profile.name || 'API profile', 100), capability, endpoint, model: text(profile.model, 200), protocol, authHeader, authPrefix, requestTemplate: jsonTemplate(profile.requestTemplate, capability === 'text' ? defaultText : capability === 'transcription' ? { model: '{{model}}', audio: '{{audio}}' } : defaultMedia, 'Request template'), responsePath: fieldPath(profile.responsePath, 'choices.0.message.content') };
    const models = typeof profile.models === 'string' ? profile.models.split(/\r?\n/).map(m => m.trim()).filter(Boolean) : profile.models || [];
    if (!Array.isArray(models) || models.length > 100 || models.some(m => typeof m !== 'string' || !m.trim() || m.length > 200 || /[\r\n\0]/.test(m))) throw new HttpError(400, '模型列表最多包含 100 个模型，每行填写一个有效模型 ID。');
    result.models = [...new Set(models.map(m => m.trim()))];
    result.modelCatalog = profile.modelCatalog === 'volcengine' ? 'volcengine' : '';
    result.pricing = pricingFor(profile.pricing);
    if (result.pricing?.source === 'mcp' && !(protocol === 'jimeng-member' || (protocol === 'vidu-mcp' && profile.mcpAdapter === 'native'))) throw new HttpError(400, '此接口暂不支持 MCP 自动报价，请配置已核实的单价。');
    if (['hailuo-mcp', 'vidu-mcp'].includes(protocol) && profile.mcpAdapter === 'native') {
      const models = mcpModels(result);
      if (!models.length) throw new HttpError(400, '此 MCP 不支持所选制作环节。');
      if (!models.some(m => m.id === result.model) && !(protocol === 'hailuo-mcp' && capability === 'voice' && result.model)) throw new HttpError(400, '请选择当前 MCP 支持的模型。');
      if (profile.scheduleMode && !['normal', 'claw_pass', 'nopeak'].includes(profile.scheduleMode)) throw new HttpError(400, '请选择有效的 Vidu 计费模式。');
      return { ...result, models: models.map(m => m.id), modelCatalog: '', mcpAdapter: 'native', mcpConfig: text(profile.mcpConfig, 3000), voiceId: text(profile.voiceId || 'female-shaonv', 200), scheduleMode: profile.scheduleMode || '', requestTemplate: { model: '{{model}}', prompt: '{{prompt}}', image: '{{image}}' }, async: protocol === 'vidu-mcp' || ['video', 'action', 'effects'].includes(capability), mcpTool: protocol === 'vidu-mcp' ? 'generate' : capability === 'image' ? 'text_to_image' : capability === 'voice' ? 'text_to_audio' : 'generate_video', mcpPollTool: protocol === 'vidu-mcp' ? 'get_task' : 'query_video_generation', jobIdPath: 'id', statusPath: 'status', successValues: ['ready'], failureValues: ['failed'], resultType: protocol === 'hailuo-mcp' ? 'local-file' : 'url', resultPath: protocol === 'hailuo-mcp' ? 'file' : 'url', pollTemplate: { jobId: '{{jobId}}' } };
    }
    if (protocol === 'openai-images') {
      if (!/^gpt-image-[A-Za-z0-9._-]+$/.test(result.model)) throw new HttpError(400, '请填写有效的 GPT 图片模型名称。');
      const options = imageOptions(profile);
      return { ...result, endpoint: imageEndpoint(endpoint).href, imageSize: options.size, imageQuality: options.quality, modelCatalog: '', authHeader: 'Authorization', authPrefix: 'Bearer ', requestTemplate: { model: '{{model}}', prompt: '{{prompt}}', n: 1, ...options }, async: false, resultType: 'base64', resultPath: 'data.0.b64_json' };
    }
    if (protocol === 'kling-api') {
      const model = result.model || 'kling-3.0';
      if (!klingModels.some(m => m.id === model)) throw new HttpError(400, '请选择已支持的可灵模型。');
      return { ...result, model, models: klingModels.map(m => m.id), modelCatalog: '', endpoint: klingBase(endpoint || undefined), authHeader: 'Authorization', authPrefix: 'Bearer ', async: true, resultType: 'url', resultPath: 'url' };
    }
    if (protocol === 'jimeng-member') {
      const cliProfile = text(profile.cliProfile || 'default', 80);
      if (!/^[a-zA-Z0-9_-]+$/.test(cliProfile)) throw new HttpError(400, 'Invalid Jimeng CLI profile.');
      return { ...result, modelCatalog: '', mcpScript: validateJimengScript(profile.mcpScript), cliProfile, async: true };
    }
    if (protocol === 'jimeng-mcp') return { ...result, mcpScript: validateJimengScript(profile.mcpScript), async: false };
    if (connectorProtocols.includes(protocol)) Object.assign(result, { mcpConfig: text(profile.mcpConfig, 3000), mcpTool: text(profile.mcpTool, 200), mcpPollTool: text(profile.mcpPollTool, 200) });
    if (protocol === 'kling-local') return { ...result, async: true, jobIdPath: 'data.task_id', statusPath: 'data.task_status', successValues: ['succeed'], failureValues: ['failed'], resultType: 'url', resultPath: 'data.task_result.videos.0.url' };
    if (capability === 'text') return result;
    if (protocol === 'elevenlabs') return { ...result, voiceId: text(profile.voiceId, 200), async: false };
    if (protocol === 'transcription-json') return { ...result, resultPath: fieldPath(profile.resultPath, 'words'), async: false };
    const pollEndpoint = text(profile.pollEndpoint, 3000);
    if (pollEndpoint) {
      if (/\{\{(?!jobId\}\})/.test(pollEndpoint)) throw new HttpError(400, 'Poll URL supports only {{jobId}}.');
      endpointUrl(pollEndpoint.replaceAll('{{jobId}}', 'sample-job'));
    }
    const statuses = (value, fallback) => {
      const array = value ?? fallback;
      if (!Array.isArray(array) || array.length > 20 || array.some(v => !['string', 'number', 'boolean'].includes(typeof v) || String(v).length > 100)) throw new HttpError(400, 'Status values must be an array of short strings, numbers or booleans.');
      return array;
    };
    if (profile.async && protocol !== 'media-json' && !connectorProtocols.includes(protocol)) throw new HttpError(400, 'Asynchronous jobs require the media-json protocol.');
    if (profile.resultType && !['url', 'base64', ...(protocol === 'hailuo-mcp' ? ['local-file'] : [])].includes(profile.resultType)) throw new HttpError(400, 'Choose URL or base64 results.');
    return { ...result, resultType: profile.resultType || 'url', resultPath: fieldPath(profile.resultPath, 'data.0.url'), async: Boolean(profile.async), jobIdPath: fieldPath(profile.jobIdPath, 'id'), statusPath: fieldPath(profile.statusPath, 'status'), successValues: statuses(profile.successValues, ['succeeded', 'completed', 'success']), failureValues: statuses(profile.failureValues, ['failed', 'error', 'cancelled']), pollEndpoint, pollMethod: profile.pollMethod === 'POST' ? 'POST' : 'GET', pollTemplate: jsonTemplate(profile.pollTemplate, {}, 'Poll template'), downloadAuth: Boolean(profile.downloadAuth) };
  });
}

export function configFor(input) {
  const profiles = profilesFor(input.profiles || []);
  const activeProfiles = {};
  for (const capability of capabilities) {
    const requested = input.activeProfiles?.[capability] || (capability === 'text' ? input.activeProfileId : '');
    activeProfiles[capability] = profiles.find(p => p.capability === capability && p.id === requested)?.id || profiles.find(p => p.capability === capability)?.id || '';
  }
  return { profiles, activeProfiles, activeProfileId: activeProfiles.text };
}
