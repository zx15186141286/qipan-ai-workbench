import path from 'node:path';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, stat, lstat, realpath, readdir, open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { HttpError, endpointUrl } from './provider.mjs';

const maxOutputBytes = 1024 * 1024;
const maxLineBytes = 256 * 1024;
const maxImageBytes = 150 * 1024 * 1024;
const maxReferenceBytes = 20 * 1024 * 1024;
const maxTimeoutMs = 360000;

function bridgeError(message, status = 502) {
  return new HttpError(status, message);
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mime: 'image/png', ext: '.png' };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { mime: 'image/jpeg', ext: '.jpg' };
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  return null;
}

export function validateJimengScript(value) {
  if (typeof value !== 'string' || value.length > 3000 || !path.isAbsolute(value) || !/\.(?:js|mjs|cjs)$/i.test(value) || /[\r\n\0]/.test(value)) {
    throw bridgeError('Choose an absolute path to the local MCP JavaScript file.', 400);
  }
  return path.normalize(value);
}

async function scriptFile(profile) {
  const filename = validateJimengScript(profile?.mcpScript);
  try {
    if (!(await stat(filename)).isFile()) throw new Error('Not a file');
    return filename;
  } catch {
    throw bridgeError('The configured MCP script does not exist or cannot be read.', 400);
  }
}

function environment(profile, apiKey, outputDir) {
  const env = { ...process.env };
  if (profile.protocol === 'jimeng-member') return { ...env, JIMENG_CLI_PROFILE: profile.cliProfile || 'default', ...(outputDir ? { JIMENG_OUTPUT_DIR: outputDir } : {}) };
  if (apiKey) env.ARK_API_KEY = apiKey;
  if (profile.endpoint) env.ARK_BASE_URL = endpointUrl(profile.endpoint);
  if (profile.model) env.ARK_MODEL = profile.model;
  if (outputDir) env.JIMENG_OUTPUT_DIR = outputDir;
  return env;
}

async function session({ profile, apiKey = '', outputDir, timeoutMs }, action) {
  const filename = await scriptFile(profile);
  const duration = Math.min(maxTimeoutMs, Math.max(100, Number(timeoutMs) || 15000));
  const env = environment(profile, apiKey, outputDir);
  let child;
  try {
    child = spawn(process.execPath, [filename], { cwd: path.dirname(filename), env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    throw bridgeError('The local MCP process could not be started.');
  }
  const decoder = new StringDecoder('utf8');
  const pending = new Map();
  let sequence = 0;
  let outputBytes = 0;
  let partial = '';
  let failure;
  const fail = error => {
    if (failure) return;
    failure = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  const closed = new Promise(resolve => child.once('close', resolve));
  const countOutput = data => {
    outputBytes += data.length;
    if (outputBytes > maxOutputBytes) {
      fail(bridgeError('The MCP process returned too much output.'));
      child.kill();
      return false;
    }
    return true;
  };
  child.on('error', () => fail(bridgeError('The local MCP process could not be started.')));
  child.on('exit', () => fail(bridgeError('The MCP process exited before completing its request.')));
  child.stdin.on('error', () => fail(bridgeError('The MCP connection was interrupted.')));
  child.stderr.on('data', countOutput);
  child.stdout.on('data', data => {
    if (!countOutput(data)) return;
    partial += decoder.write(data);
    let newline;
    while ((newline = partial.indexOf('\n')) !== -1) {
      const line = partial.slice(0, newline).trim();
      partial = partial.slice(newline + 1);
      if (Buffer.byteLength(line) > maxLineBytes) {
        fail(bridgeError('The MCP process returned an oversized response.'));
        child.kill();
        return;
      }
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch {
        fail(bridgeError('The MCP process returned an invalid protocol response.'));
        child.kill();
        return;
      }
      if (!message || typeof message !== 'object') continue;
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      pending.delete(message.id);
      if (message.error || message.result?.isError) waiter.reject(bridgeError('The MCP tool reported a failure. Check the local MCP configuration and provider account.'));
      else if (!Object.hasOwn(message, 'result')) waiter.reject(bridgeError('The MCP response is missing its result.'));
      else waiter.resolve(message.result);
    }
    if (Buffer.byteLength(partial) > maxLineBytes) {
      fail(bridgeError('The MCP process returned an oversized response.'));
      child.kill();
    }
  });
  const timer = setTimeout(() => {
    fail(bridgeError('The MCP request timed out. A generation request may already have been accepted; check the provider before submitting again.'));
    child.kill();
  }, duration);
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', error => {
      if (error) fail(bridgeError('The MCP connection was interrupted.'));
    });
  });
  try {
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'video-workflow-studio', version: '1.0.0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const listed = await call('tools/list');
    const requiredTool = profile?.protocol === 'jimeng-member' ? 'member_status' : 'generate_image';
    if (!Array.isArray(listed?.tools) || !listed.tools.some(tool => tool?.name === requiredTool)) {
      throw bridgeError(`The MCP server does not expose the ${requiredTool} tool.`);
    }
    return await action(call, listed);
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 1000);
    await closed;
    clearTimeout(force);
  }
}

export async function describeJimengMcp({ profile, apiKey = '', timeoutMs = 15000 }) {
  return session({ profile, apiKey, timeoutMs }, async (call, listed) => {
    return { connected: true, protocol: 'jimeng-mcp', tools: (listed?.tools || []).map(tool => tool.name).filter(Boolean) };
  });
}

function generationArguments(input, profile) {
  if (!input || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 100000) throw bridgeError('Enter an image prompt under 100000 characters.', 400);
  const size = input.size || input.aspectRatio || '1:1';
  if (typeof size !== 'string' || !/^(?:[1-9]\d?:[1-9]\d?|\d{3,5}x\d{3,5}|[1-4]K)$/.test(size)) throw bridgeError('Choose a valid image size or aspect ratio.', 400);
  const args = { prompt: input.prompt.trim(), size };
  const model = input.model || profile.model;
  if (model) {
    if (typeof model !== 'string' || model.length > 200 || /[\r\n\0]/.test(model)) throw bridgeError('Enter a valid model identifier.', 400);
    args.model = model;
  }
  if (input.image) {
    if (typeof input.image !== 'string' || input.image.length > Math.ceil(maxReferenceBytes * 4 / 3) + 100) throw bridgeError('Reference images must be under 20 MB.', 400);
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.image);
    if (!match || match[2].length % 4 === 1) throw bridgeError('Reference images must be PNG, JPEG or WebP data URLs.', 400);
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > maxReferenceBytes || imageType(bytes)?.mime !== match[1]) throw bridgeError('The reference image content does not match its image type.', 400);
    args.image = input.image;
  }
  if (input.seed !== undefined) {
    if (!Number.isSafeInteger(input.seed)) throw bridgeError('The image seed must be an integer.', 400);
    args.seed = input.seed;
  }
  return args;
}

async function generatedImage(outputDir) {
  const directory = await realpath(outputDir);
  const candidates = [];
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length > 100) throw bridgeError('The MCP output directory contains too many files.');
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filename = path.join(directory, entry.name);
    const info = await lstat(filename);
    if (!info.isFile() || info.isSymbolicLink() || info.size === 0 || info.size > maxImageBytes) continue;
    if (path.dirname(await realpath(filename)) !== directory) continue;
    candidates.push({ filename, modified: info.mtimeMs });
  }
  candidates.sort((a, b) => b.modified - a.modified || a.filename.localeCompare(b.filename));
  for (const { filename } of candidates) {
    const handle = await open(filename, 'r');
    try {
      const header = Buffer.alloc(12);
      await handle.read(header, 0, 12, 0);
      const type = imageType(header);
      if (!type) continue;
      const buffer = await handle.readFile();
      if (!buffer.length || buffer.length > maxImageBytes || !imageType(buffer)) continue;
      return { buffer, ...type, filename };
    } finally { await handle.close(); }
  }
  throw bridgeError('The MCP request completed without a valid image in its assigned output directory.');
}

export async function runJimengMcp({ profile, apiKey = '', input, outputRoot, timeoutMs = 330000 }) {
  const args = generationArguments(input, profile);
  await scriptFile(profile);
  if (typeof outputRoot !== 'string' || !path.isAbsolute(outputRoot)) throw bridgeError('The MCP output directory must be an absolute project path.', 400);
  let outputDir;
  try {
    await mkdir(outputRoot, { recursive: true });
    outputDir = await mkdtemp(path.join(await realpath(outputRoot), 'jimeng-'));
  } catch { throw bridgeError('The MCP output directory could not be created.'); }
  const toolName = 'generate_image';
  await session({ profile, apiKey, outputDir, timeoutMs }, call => call('tools/call', { name: toolName, arguments: args }));
  try { return await generatedImage(outputDir); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    throw bridgeError('The generated MCP image could not be read.');
  }
}

export async function callJimengMember(profile, name, args = {}, outputDir, timeoutMs = 330000) {
  return session({ profile: { ...profile, protocol: 'jimeng-member' }, outputDir, timeoutMs }, async (call, listed) => {
    if (name === 'member_prepare_video' && args.video) {
      const properties = listed.tools.find(tool => tool.name === name)?.inputSchema?.properties;
      if (!properties?.video || !properties?.videoUploadId) throw bridgeError('当前即梦 MCP 尚未升级参考视频支持，请更新会员桥接模块后重试。', 400);
    }
    const result = await call('tools/call', { name, arguments: args });
    if (result.structuredContent) return result.structuredContent;
    try { return JSON.parse(result.content?.find(item => item.type === 'text')?.text); }
    catch { throw bridgeError('即梦会员 MCP 返回无效数据。'); }
  });
}
