import { callJimengMember } from './jimeng-mcp.mjs';
import { HttpError } from './provider.mjs';
import { memberReferenceMode } from '../public/jimeng-capabilities.js';

export function validateMemberInput(models, input) {
  const model = models.find(item => item.model === input.model);
  if (!model) throw new HttpError(400, '请同步即梦官方目录并选择其中的模型。');
  const mode = memberReferenceMode(model, input);
  if (!mode) throw new HttpError(400, '所选即梦模型不支持当前参考素材组合，请切换模型或移除参考素材。');
  const flag = name => mode.flags?.find(item => item.flag === '--' + name);
  const duration = flag('duration');
  const value = Number(input.duration);
  if (!Number.isFinite(value) || value < 3 || (duration?.min !== undefined && value < duration.min) || (duration?.max !== undefined && value > duration.max) || (duration?.values && !duration.values.includes(String(value))) || (duration?.step && Math.abs((value - (duration.min || 0)) / duration.step - Math.round((value - (duration.min || 0)) / duration.step)) > 0.00001)) throw new HttpError(400, `所选模型不支持 ${value} 秒，请调整关联镜头时长（${duration?.min ?? ''}–${duration?.max ?? ''} 秒）。`);
  if (flag('ratio')?.values && !flag('ratio').values.includes(input.aspectRatio)) throw new HttpError(400, '所选模型不支持项目画幅。');
  if (flag('prompt')?.maxLength && input.prompt.length > flag('prompt').maxLength) throw new HttpError(400, '提示词超过所选模型长度限制。');
  const resolutions = flag('resolution');
  const resolution = input.resolution || resolutions?.defaultValue;
  if (resolutions?.required && !resolution) throw new HttpError(400, '所选模型需要指定分辨率。');
  if (resolution && resolutions?.values && !resolutions.values.includes(resolution)) throw new HttpError(400, '所选模型不支持此分辨率。');
  return { ...input, resolution };
}

export function createMemberCatalog({ readJson, atomic, filename }) {
  const auth = new Map();
  const key = profile => `${profile.mcpScript}:${profile.cliProfile || 'default'}`;
  async function state(profile) {
    const status = await callJimengMember(profile, 'member_status');
    const stored = await readJson(filename, {});
    const catalog = stored[profile.id];
    return { ...status, models: status.account?.userId === catalog?.accountId && catalog?.connection === key(profile) ? catalog.models : [], syncedAt: catalog?.syncedAt || '', auth: auth.get(key(profile))?.status || '' };
  }
  async function sync(profile) {
    const status = await callJimengMember(profile, 'member_status');
    if (!status.loggedIn) throw new HttpError(400, '请先登录即梦账号。');
    const list = await callJimengMember(profile, 'member_models');
    const models = (list.items || []).map(item => ({ ...item, id: item.model, name: item.displayName || item.model, source: 'jimeng-member', availability: 'catalog' }));
    const all = await readJson(filename, {});
    const syncedAt = new Date().toISOString();
    all[profile.id] = { connection: key(profile), accountId: status.account.userId, models, syncedAt };
    await atomic(filename, JSON.stringify(all, null, 2));
    return { ...status, models, syncedAt };
  }
  async function login(profile) {
    const existing = auth.get(key(profile));
    if (existing?.status === 'waiting') return { status: 'authorization_required', url: existing.url };
    const result = await callJimengMember(profile, 'member_login');
    if (result.status !== 'authorization_required') return { status: result.status };
    const url = new URL(result.challenge?.verificationUriComplete || result.challenge?.verificationUri);
    if (url.protocol !== 'https:' || url.hostname !== 'jimeng.jianying.com') throw new HttpError(502, '即梦返回的授权地址无效。');
    const attempt = { status: 'waiting', url: url.href };
    auth.set(key(profile), attempt);
    callJimengMember(profile, 'member_auth_wait', { deviceCode: result.challenge.deviceCode }).then(value => { attempt.status = value.status === 'logged_in' ? 'logged_in' : 'failed'; }, () => { attempt.status = 'failed'; });
    return { status: result.status, url: url.href };
  }
  return { state, sync, login };
}
