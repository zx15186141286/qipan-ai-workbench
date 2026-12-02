const labels = { authentication: '鉴权或权限', rate_limit: '服务商限流', quota: '余额或额度', configuration: '配置已变化', network: '网络或超时', upstream: '服务商异常', response: '结果解析', input: '请求参数', interrupted: '提交中断', generation: '生成失败', unknown: '待核实' };
const phases = { submit: '提交', query: '查询', import: '下载或导入' };

export function taskFeedback(job, { esc, button }) {
  const chain = job.captionChain;
  const chainLabels = { waiting_voice: '等待配音', transcribing: '正在转写', done: '字幕已回填', attention: '字幕待处理' };
  const chainView = chain ? `<div class="task-feedback"><span class="badge ${chain.status === 'done' ? 'green' : 'amber'}">${esc(chainLabels[chain.status] || chain.status)}</span>${chain.error ? `<p class="small-text">${esc(chain.error)}</p>` : ''}${chain.status === 'attention' ? button('pipeline-resume-captions', '继续字幕串联', 'captions', 'quiet small', `data-id="${esc(job.id)}"`) : ''}</div>` : job.parentJobId ? '<span class="small-text muted">配音关联字幕</span>' : '';
  const cost = job.cost;
  const costView = cost ? `<span class="small-text muted">${cost.actual ? `已核对实付：${Number(cost.actual.amount)} ${esc(cost.actual.currency)}` : cost.released ? '预算占用已释放' : cost.estimate?.amount == null ? '费用：未定价' : `${['ready', 'imported'].includes(job.status) ? '完成估算' : '预计占用'}：${Number(cost.estimate.amount)} ${esc(cost.estimate.currency)}`}</span>` : '';
  if (!job.error && !['failed', 'uncertain'].includes(job.status)) return chainView + costView;
  const failure = job.failure;
  return chainView + costView + `<div class="task-feedback">${failure ? `<span class="badge amber">${esc(phases[failure.stage] || '任务')} · ${esc(labels[failure.category] || '待核实')}${failure.httpStatus ? ` · HTTP ${Number(failure.httpStatus)}` : ''}</span>` : ''}<p class="small-text">${esc(job.recovery?.message || '请核实原任务。')}</p>${job.status === 'ready' && job.recovery?.canQuery ? button('pipeline-poll-job', '刷新原任务下载地址', 'refresh-cw', 'quiet small', `data-id="${esc(job.id)}"`) : ''}</div>`;
}
