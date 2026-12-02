import { HttpError } from './provider.mjs';

const fail = message => { throw new HttpError(400, message); };
export const roundMoney = value => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
const amountFor = value => {
  if (value === '' || value == null) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e8) fail('单价或费用须为 0 至 100000000 之间的数字。');
  return roundMoney(amount);
};

export function pricingFor(input) {
  if (!input) return null;
  if (input.source === 'mcp') return { source: 'mcp', currency: 'CREDIT', unit: 'task', unitPrice: null, models: [] };
  if (!['task', 'second', 'character'].includes(input.unit)) fail('请选择按次、按秒或按千字符计费。');
  if (!['CNY', 'USD', 'CREDIT'].includes(input.currency)) fail('请选择 CNY、USD 或 CREDIT 计费单位。');
  if (input.models && (!Array.isArray(input.models) || input.models.length > 100)) fail('模型单价最多 100 条。');
  const seen = new Set();
  const models = (input.models || []).map(row => {
    const model = typeof row.model === 'string' ? row.model.trim() : '';
    if (!model || model.length > 200 || /[\r\n\0]/.test(model) || seen.has(model)) fail('模型单价的模型 ID 不能为空或重复。');
    seen.add(model);
    const unitPrice = amountFor(row.unitPrice);
    if (unitPrice === null) fail('请填写模型单价。');
    return { model, unitPrice };
  });
  return { currency: input.currency, unit: input.unit, unitPrice: amountFor(input.unitPrice), models };
}

export function estimateCost(profile, { model, prompt = '', duration }) {
  const pricing = pricingFor(profile.pricing);
  if (profile.capability === 'transcription' && pricing?.unit === 'character') fail('语音转写无法预知识别字符数，请配置按次或按秒单价。');
  const price = pricing?.models.find(row => row.model === model)?.unitPrice ?? pricing?.unitPrice;
  const quantity = pricing?.unit === 'second' ? Number(duration) : pricing?.unit === 'character' ? [...prompt].length / 1000 : 1;
  if (!Number.isFinite(quantity) || quantity < 0) fail('无法计算本次计费数量，请检查时长或文本。');
  const amount = price == null ? null : roundMoney(price * quantity);
  if (amount !== null && amount > 1e8) fail('本次预计费用超过支持上限。');
  return { amount, currency: pricing?.currency || '', unit: pricing?.unit || 'task', unitPrice: price ?? null, quantity, model, profileId: profile.id, profileName: profile.name };
}

export function quotedCost(profile, input, credits, note = '') {
  if (typeof credits !== 'number' || !Number.isFinite(credits) || credits < 0 || credits > 1e8) throw new HttpError(502, 'MCP 未返回有效积分报价，未提交生成。');
  return { ...estimateCost({ ...profile, pricing: null }, input), amount: roundMoney(credits), currency: 'CREDIT', unitPrice: roundMoney(credits), source: 'mcp', quotedAt: new Date().toISOString(), note };
}

function stateFor(job) {
  if (job.cost?.actual) return 'confirmed';
  if (job.cost?.released) return 'released';
  if (['ready', 'imported'].includes(job.status)) return 'estimated';
  if (['failed', 'uncertain'].includes(job.status)) return 'unverified';
  return 'reserved';
}

export function costReport(project, jobs) {
  const entries = [];
  for (const job of jobs) {
    const estimate = job.cost?.estimate || { amount: null, currency: '', unit: 'task', quantity: 1, model: job.snapshot?.model || '', profileId: job.profileId, profileName: job.snapshot?.name || '' };
    const status = stateFor(job);
    const actual = job.cost?.actual;
    entries.push({ jobId: job.id, title: job.title || job.id, capability: job.capability, deleted: Boolean(job.deletedAt), status, estimate, amount: actual ? actual.amount : status === 'released' ? 0 : estimate.amount, currency: actual?.currency || estimate.currency, note: actual?.note || '', updatedAt: actual?.updatedAt || job.updatedAt, editable: !['submitting', 'pending', 'awaiting_approval'].includes(job.status) });
    if (job.cost?.followup && !jobs.some(child => child.parentJobId === job.id) && job.status !== 'failed' && !job.deletedAt) {
      entries.push({ jobId: job.id, title: `${job.title || job.id} · 后续字幕`, capability: 'transcription', status: 'reserved', estimate: job.cost.followup, amount: job.cost.followup.amount, currency: job.cost.followup.currency, followup: true, editable: false });
    }
  }
  const currency = project.workflow.currency;
  const manual = roundMoney(project.workflow.costs.reduce((sum, row) => sum + row.amount, 0));
  const sum = statuses => roundMoney(entries.filter(row => statuses.includes(row.status) && row.currency === currency).reduce((value, row) => value + (row.amount || 0), 0));
  const confirmed = sum(['confirmed']), estimated = sum(['estimated']), reserved = sum(['reserved', 'unverified']);
  const unknown = entries.filter(row => row.amount === null).length;
  const foreign = entries.filter(row => row.amount > 0 && row.currency !== currency).length;
  const committed = roundMoney(manual + confirmed + estimated + reserved);
  return { currency, budget: project.workflow.budget, manual, confirmed, estimated, reserved, committed, unknown, foreign, remaining: project.workflow.budget > 0 ? roundMoney(project.workflow.budget - committed) : null, entries };
}

export function budgetCheck(project, jobs, estimates, { parentJobId = '' } = {}) {
  // The child replaces its parent's reserved follow-up in the same locked transaction.
  const existing = parentJobId ? jobs.map(job => job.id === parentJobId ? { ...job, cost: { ...job.cost, followup: null } } : job) : jobs;
  const report = costReport(project, existing);
  let reason = '';
  if (report.budget > 0) {
    if (estimates.some(item => item.amount === null)) reason = '已设置预算上限，请先为当前模型及后续字幕配置单价。';
    else if (estimates.some(item => item.amount > 0 && item.currency !== report.currency)) reason = '计费币种与项目预算不同，请核对币种；不自动换算汇率或积分。';
    else if (report.unknown || report.foreign) reason = '已有未定价或不同币种的任务费用，请先在预算账本中核对。';
    else if (roundMoney(report.committed + estimates.reduce((sum, row) => sum + row.amount, 0)) > report.budget) reason = '本次预计费用超过剩余预算，请调整预算或选择其他模型。';
  }
  return { allowed: !reason, reason, report };
}

export function actualCost(input) {
  const amount = amountFor(input.amount);
  if (amount === null || !['CNY', 'USD', 'CREDIT'].includes(input.currency)) fail('请填写核对后的费用和币种。');
  return { amount, currency: input.currency, note: String(input.note || '').slice(0, 500), updatedAt: new Date().toISOString() };
}
