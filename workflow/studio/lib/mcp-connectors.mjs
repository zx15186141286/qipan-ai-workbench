import path from 'node:path';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createHash, createHmac } from 'node:crypto';
import { parse } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HttpError, endpointUrl } from './provider.mjs';
import { decodeMcpResult, managedMcp, runMcpGeneration } from './mcp-generation.mjs';

export const connectorProtocols = ['hailuo-mcp', 'vidu-mcp', 'kling-local'];
const findConfig = (value, name) => {
  if (!value || typeof value !== 'object') return null;
  if (value.serverName === name) return value;
  for (const child of Object.values(value)) { const found = findConfig(child, name); if (found) return found; }
  return null;
};
async function connection(profile, key) {
  if (!path.isAbsolute(profile.mcpConfig || '')) throw new HttpError(400, '请填写 MCP 配置文件绝对路径。');
  let source;
  try { source = await readFile(profile.mcpConfig, 'utf8'); } catch { throw new HttpError(400, 'MCP 配置文件无法读取。'); }
  if (source.length > 1000000) throw new HttpError(400, 'MCP configuration is too large.');
  let config;
  try {
    config = profile.protocol === 'kling-local' ? JSON.parse(source) : findConfig(parse(source), profile.protocol === 'hailuo-mcp' ? 'hailuo' : 'vidu');
  } catch { throw new HttpError(400, 'MCP configuration is invalid.'); }
  if (!config) throw new HttpError(400, 'MCP 配置中未找到对应服务。');
  const identity = createHash('sha256').update(JSON.stringify({ config, endpoint: profile.endpoint, key })).digest('hex');
  return { config, identity };
}
export async function connectorIdentity(profile, key) { return (await connection(profile, key)).identity; }

async function session(profile, key, outputRoot, action) {
  const { config } = await connection(profile, key);
  const client = new Client({ name: 'video-workflow', version: '1.2.0' });
  let transport;
  if (profile.protocol === 'hailuo-mcp') {
    if (!path.isAbsolute(config.command || '') || !/^uvx(?:\.exe)?$/i.test(path.basename(config.command)) || JSON.stringify(config.args) !== '["minimax-mcp"]') throw new HttpError(400, '海螺配置必须使用 uvx minimax-mcp。');
    const env = { ...process.env, ...config.env };
    const configuredHost = env.MINIMAX_API_HOST ? endpointUrl(env.MINIMAX_API_HOST) : '';
    const requestedHost = profile.endpoint ? endpointUrl(profile.endpoint) : configuredHost;
    if (profile.endpoint && (!configuredHost || new URL(requestedHost).origin !== new URL(configuredHost).origin) && !key) throw new HttpError(400, '更换海螺域名时，请单独填写新服务的密钥。');
    if (key) env.MINIMAX_API_KEY = key;
    if (profile.endpoint) env.MINIMAX_API_HOST = requestedHost;
    if (outputRoot) { await mkdir(outputRoot, { recursive: true }); env.MINIMAX_MCP_BASE_PATH = outputRoot; env.MINIMAX_API_RESOURCE_MODE = 'local'; }
    transport = new StdioClientTransport({ command: config.command, args: ['minimax-mcp'], env, stderr: 'pipe', maxBufferSize: 2 * 1024 * 1024 });
    transport.stderr?.on('data', () => {});
  } else {
    const url = endpointUrl(profile.endpoint || config.url);
    if (profile.endpoint && new URL(url).origin !== new URL(endpointUrl(config.url)).origin && !key) throw new HttpError(400, '更换 MCP 域名时，请单独填写新服务的密钥。');
    const headers = key ? { [profile.authHeader]: profile.authPrefix + key } : config.headers || {};
    transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers }, fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }), reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 } });
  }
  const timeout = profile.protocol === 'hailuo-mcp' && profile.capability === 'image' ? 650000 : 150000;
  const timer = setTimeout(() => { void client.close(); }, timeout);
  try { await client.connect(transport, { timeout: 90000 }); return await action(client); }
  catch (error) { if (error instanceof HttpError) throw error; const failure = new HttpError(502, 'MCP 请求未完成；检查本地服务、凭据或远程任务后再操作。'); if (error.definiteFailure) failure.definiteFailure = true; throw failure; }
  finally { clearTimeout(timer); await client.close().catch(() => {}); await transport.close().catch(() => {}); }
}

export async function inspectConnector(profile, key) {
  if (profile.protocol === 'kling-local') {
    const { config } = await connection(profile, key);
    return { connected: true, credentialsPresent: Boolean(config.accessKey && (key || config.secretKey)), tools: [{ name: 'submit_video', inputSchema: { properties: { prompt: { type: 'string' }, duration: { enum: [5, 10] }, model: { type: 'string' } } } }, { name: 'query_video', inputSchema: { properties: { jobId: { type: 'string' } } } }] };
  }
  return session(profile, key, null, async client => {
    const result = await client.listTools();
    return { connected: true, tools: result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
  });
}

export async function callConnector(profile, key, args, poll, outputRoot, beforeGenerate) {
  if (managedMcp(profile) && profile.mcpAdapter === 'native') {
    return session(profile, key, outputRoot, client => runMcpGeneration(profile, args, poll, outputRoot, async (name, input) => {
      const timeout = profile.protocol === 'hailuo-mcp' && profile.capability === 'image' ? 640000 : 140000;
      return decodeMcpResult(await client.callTool({ name, arguments: input }, undefined, { timeout }));
    }, fetch, beforeGenerate));
  }
  if (profile.protocol === 'kling-local') {
    const { config } = await connection(profile, key);
    const endpoint = endpointUrl(profile.endpoint || config.baseUrl || 'https://api.klingai.com');
    if (profile.endpoint && new URL(endpoint).origin !== new URL(endpointUrl(config.baseUrl || 'https://api.klingai.com')).origin && !key) throw new HttpError(400, '更换可灵域名时需要独立填写新服务密钥。');
    if (!config.accessKey || !(key || config.secretKey)) throw new HttpError(400, '可灵配置缺少 AccessKey / SecretKey。');
    const now = Math.floor(Date.now() / 1000);
    const unsigned = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: config.accessKey, exp: now + 1800, nbf: now - 5 })).toString('base64url');
    const token = unsigned + '.' + createHmac('sha256', key || config.secretKey).update(unsigned).digest('base64url');
    const image = Boolean(args.image || args.imageMode);
    const route = image ? 'image2video' : 'text2video';
    if (!poll && ![5, 10].includes(Number(args.duration))) throw new HttpError(400, '当前可灵适配仅支持 5 秒或 10 秒镜头。');
    const body = { model_name: profile.model || config.model, prompt: args.prompt, duration: String(args.duration), negative_prompt: args.negativePrompt || '', mode: 'std', ...(image && !poll ? { image: args.image.replace(/^data:[^;]+;base64,/, '') } : { aspect_ratio: args.aspectRatio }) };
    if (!poll && !body.model_name) throw new HttpError(400, '请填写可灵模型。');
    const response = await fetch(`${endpoint.replace(/\/$/, '')}/v1/videos/${route}${poll ? '/' + encodeURIComponent(args.jobId) : ''}`, { method: poll ? 'GET' : 'POST', redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(poll ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new HttpError(502, `可灵返回 HTTP ${response.status}，请核实服务商任务。`);
    const data = await response.json();
    if (data.code !== 0 && data.code !== undefined) throw new HttpError(502, '可灵拒绝请求，请检查配置及账户。');
    return data;
  }
  const tool = poll ? profile.mcpPollTool : profile.mcpTool;
  if (!tool) throw new HttpError(400, '请先填写 MCP 提交 / 查询工具名称。');
  return session(profile, key, outputRoot, async client => {
    const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 140000 });
    if (result.isError) throw new Error('Tool failed');
    if (result.structuredContent) return result.structuredContent;
    const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    try { return JSON.parse(text); } catch { return { text }; }
  });
}
