export function classifyFailure(error, stage = 'submit') {
  const message = String(error?.message || '');
  const httpStatus = Number(error?.providerStatus || message.match(/HTTP\s+(\d{3})/i)?.[1]) || null;
  let category = 'unknown';
  if (httpStatus === 401 || httpStatus === 403) category = 'authentication';
  else if (httpStatus === 429) category = 'rate_limit';
  else if (httpStatus === 402 || (!httpStatus && /quota|balance|积分|余额|额度/i.test(message))) category = 'quota';
  else if (/configuration|配置.*变化|配置.*变更/i.test(message)) category = 'configuration';
  else if (httpStatus === 408 || /timed? ?out|timeout|超时|request failed|fetch failed/i.test(message)) category = 'network';
  else if (httpStatus >= 500) category = 'upstream';
  else if (/result field|response field|valid JSON|未返回|base64|MIME|file.*match/i.test(message)) category = 'response';
  else if (error?.status === 400 || (httpStatus >= 400 && httpStatus < 500)) category = 'input';
  else if (/stopped|restart|中断/i.test(message)) category = 'interrupted';
  else if (/provider reported|服务报告|生成失败/i.test(message)) category = 'generation';
  return { category, stage, httpStatus, transient: ['network', 'upstream', 'rate_limit'].includes(category) };
}

export function recoveryFor(job) {
  const canQuery = Boolean(job.providerJobId && job.snapshot?.async && ['pending', 'uncertain', 'ready'].includes(job.status));
  const canImport = Boolean(job.result && ['ready', 'imported'].includes(job.status));
  if (job.failure?.stage === 'import' && canImport) return { action: 'import', canQuery, label: '重新下载并采用', message: '生成结果已记录，可重试下载和导入。' };
  if (canQuery && (job.error || job.status === 'uncertain')) return { action: 'query', canQuery, label: '恢复原任务', message: '已有服务商任务编号，可查询原任务并恢复结果。' };
  if (job.status === 'uncertain') return { action: 'verify', canQuery, label: '核实原任务', message: '尚未确认服务商是否受理，请先在服务商后台核实；重新生成可能再次计费。' };
  if (job.status === 'failed') {
    const messages = { authentication: '请检查原接口密钥及生成权限。', quota: '请检查服务商余额、套餐与模型额度。', rate_limit: '服务商限流，请稍后再手动提交。', configuration: '请恢复原接口配置后处理此任务。', input: '请检查模型、参考素材及请求参数。' };
    return { action: 'configure', canQuery, label: '检查配置后重新生成', message: messages[job.failure?.category] || '服务商报告失败，请检查任务详情后再选择模型重新生成。' };
  }
  return { action: '', canQuery, label: '', message: '' };
}
