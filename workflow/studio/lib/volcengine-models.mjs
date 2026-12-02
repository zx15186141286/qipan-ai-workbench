import path from 'node:path';
import { randomUUID } from 'node:crypto';
import signerModule from '@volcengine/openapi/lib/base/sign.js';
import { HttpError } from './provider.mjs';

// Import only the official signer. Requests use Node fetch, not SDK service clients.
const Signer = signerModule.default;
const clean = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';
export const usesArkCatalog = profile => profile?.modelCatalog === 'volcengine' || profile?.protocol === 'jimeng-mcp';
export function endpointState(value) {
  if (/^(running|ready)$/i.test(value)) return 'ready';
  if (/^(stopped|failed|deleted|deleting|stopping|disabled|expired)$/i.test(value)) return 'unavailable';
  return 'unknown';
}

export async function queryArk(connection, body) {
  const host = `ark.${connection.region}.volcengineapi.com`;
  const request = { region: connection.region, method: 'POST', pathname: '/', params: { Action: 'ListEndpoints', Version: '2024-01-01' }, headers: { Host: host, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  new Signer(request, 'ark').addAuthorization({ accessKeyId: connection.accessKey, secretKey: connection.secretKey });
  try {
    const response = await fetch(`https://${host}/?${new URLSearchParams(request.params)}`, { method: 'POST', headers: request.headers, body: request.body, signal: AbortSignal.timeout(20000), redirect: 'error' });
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new Error('oversize');
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!response.ok || data.ResponseMetadata?.Error) {
      if ([401, 403].includes(response.status) || /access|auth|signature|denied/i.test(data.ResponseMetadata?.Error?.Code || '')) throw new HttpError(403, '官方查询鉴权失败：请检查 AK/SK、区域及 ark:ListEndpoints 权限。');
      throw new HttpError(502, '官方接入点查询失败，请稍后重试并检查区域配置。');
    }
    return data.Result ?? data;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, '无法读取官方接入点：网络超时或响应无效，原有列表已保留。');
  }
}

export function createVolcengineCatalog({ workflowDir, atomic, readJson, locked, query = queryArk }) {
  const filename = path.join(workflowDir, '.env.volcengine');
  const load = () => readJson(filename, { region: 'cn-beijing', projectName: '', accessKey: '', secretKey: '', revision: '', models: [], syncedAt: '' });
  const save = value => atomic(filename, JSON.stringify(value, null, 2));
  const expose = value => ({ region: value.region, projectName: value.projectName, hasCredentials: Boolean(value.accessKey && value.secretKey), models: value.models || [], syncedAt: value.syncedAt || '' });
  let pending;
  return {
    async publicState() { return expose(await load()); },
    async update(input) {
      return locked(async () => {
        const previous = await load();
        const region = input.region ?? previous.region;
        if (typeof region !== 'string' || region.length > 50 || !/^[a-z]{2}-[a-z]+(?:-\d+)?$/.test(region)) throw new HttpError(400, '请输入有效区域，例如 cn-beijing。');
        const projectName = clean(input.projectName ?? previous.projectName, 128).trim();
        const credential = (key) => {
          if (input[key] !== undefined && typeof input[key] !== 'string') throw new HttpError(400, '查询凭据格式无效。');
          const value = input.clearCredentials ? '' : input[key]?.trim() || previous[key];
          if (typeof value !== 'string' || value.length > 2048 || /[\s\0]/.test(value)) throw new HttpError(400, '查询凭据格式无效。');
          return value;
        };
        const next = { ...previous, region, projectName, accessKey: credential('accessKey'), secretKey: credential('secretKey') };
        if (['region', 'projectName', 'accessKey', 'secretKey'].some(key => next[key] !== previous[key])) Object.assign(next, { models: [], syncedAt: '', revision: randomUUID() });
        await save(next);
        return expose(next);
      });
    },
    async sync() {
      if (pending) return pending;
      pending = (async () => {
        const connection = await load();
        if (!connection.accessKey || !connection.secretKey) throw new HttpError(400, '请先保存官方查询 AK 和 SK。');
        const models = []; const ids = new Set();
        let complete = false;
        const deadline = Date.now() + 60000;
        for (let page = 1; page <= 50; page++) {
          if (Date.now() > deadline) throw new HttpError(504, '同步超过一分钟，请缩小云项目范围后重试。');
          const result = await query(connection, { PageNumber: page, PageSize: 100, ...(connection.projectName ? { ProjectName: connection.projectName } : {}) });
          if (!Array.isArray(result.Items) || !Number.isInteger(result.TotalCount) || result.TotalCount < 0 || result.Items.length > 100) throw new HttpError(502, '官方模型列表格式无效，原有列表已保留。');
          for (const item of result.Items) {
            if (typeof item.Id !== 'string' || !/^ep-[a-zA-Z0-9-]+$/.test(item.Id) || item.Id.length > 200 || ids.has(item.Id)) throw new HttpError(502, '官方分页数据重复或无效，请重新同步。');
            ids.add(item.Id);
            const model = item.ModelReference?.FoundationModel;
            const status = clean(item.Status, 80);
            models.push({ id: item.Id, name: clean(item.Name) || item.Id, modelName: clean(model?.Name), version: clean(model?.ModelVersion), status, availability: endpointState(status), type: clean(item.EndpointModelType, 80), source: 'volcengine' });
          }
          if (models.length >= result.TotalCount) { complete = true; break; }
          if (!result.Items.length) break;
        }
        if (!complete) throw new HttpError(502, '接入点列表未完整返回，请缩小云项目范围后重试。');
        return locked(async () => {
          const current = await load();
          if (current.revision !== connection.revision) throw new HttpError(409, '查询配置已更改，请重新同步。');
          const next = { ...current, models, syncedAt: new Date().toISOString() };
          await save(next);
          return expose(next);
        });
      })();
      try { return await pending; } finally { pending = null; }
    },
    async validate(profile, model) {
      if (!usesArkCatalog(profile)) return;
      const item = (await load()).models?.find(item => item.id === model);
      if (item && item.availability !== 'ready') throw new HttpError(400, '此官方接入点尚未就绪，请同步列表或选择其他模型。');
    }
  };
}
