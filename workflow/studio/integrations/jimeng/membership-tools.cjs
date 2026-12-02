'use strict'
const path = require('node:path')
const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')

const executable = process.env.JIMENG_CLI_PATH || path.join(__dirname, 'vendor', '1_0_0_72', 'dreamina-canvas.exe')
const profile = process.env.JIMENG_CLI_PROFILE || 'default'
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)
function required(value, name) {
  if (typeof value !== 'string' || !value || value.length > 100000 || value.includes('\0')) throw new Error(`Invalid ${name}`)
  return value
}
function identities(args) {
  for (const key of ['canvasId', 'submitId']) if (!uuid(args[key])) throw new Error(`Invalid ${key}`)
}

function cli(args, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args, '--profile', profile, '--format', 'json', '--non-interactive'], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []; let size = 0; let failure
    const timer = setTimeout(() => { failure = new Error('Jimeng CLI timed out; keep the existing task identifiers.'); child.kill() }, timeout)
    child.stdout.on('data', data => { size += data.length; if (size > 8 * 1024 * 1024) { failure = new Error('Jimeng CLI output too large'); child.kill() } else chunks.push(data) })
    child.stderr.resume()
    child.once('error', () => { clearTimeout(timer); reject(new Error('Cannot start the official Jimeng CLI.')) })
    child.once('close', () => {
      clearTimeout(timer)
      if (failure) return reject(failure)
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'), (key, value, context) => key === 'userId' && typeof value === 'number' ? context.source : value)) }
      catch { reject(new Error('Invalid official CLI JSON response.')) }
    })
  })
}
function data(result) {
  if (!result.ok) {
    const error = new Error(`即梦 CLI: ${result.error?.message || '请求失败'} (${result.error?.code ?? 'unknown'}${result.error?.reason ? ', ' + result.error.reason : ''})`)
    throw error
  }
  return result.data
}
async function account(expected) {
  const value = data(await cli(['auth', 'account']))
  // Preserve large numeric user IDs without rounding by requiring a stable account fingerprint.
  const id = String(value.userId)
  if (expected && id !== expected) throw new Error('即梦登录账号已变化，请恢复原账号后继续该任务。')
  return { userId: id, displayName: value.displayName || '', isVip: value.isVip, availableCredits: value.availableCredits }
}
const schema = (name, description, properties = {}, requiredFields = []) => ({ name, description, inputSchema: { type: 'object', properties, required: requiredFields } })
const str = { type: 'string' }
const base = { canvasId: str, submitId: str, accountId: str }
function reference(value, type, id) {
  if (!value) return null
  if (!uuid(id)) throw new Error(`Invalid ${type} upload identity`)
  const limit = (type === 'image' ? 20 : 150) * 1024 * 1024
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4 + 100) throw new Error(`Invalid ${type} reference size`)
  const match = /^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|webm));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || !match[1].startsWith(type + '/')) throw new Error(`Invalid ${type} reference format`)
  const bytes = Buffer.from(match[2], 'base64')
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== match[2]) throw new Error(`Invalid ${type} reference data`)
  const format = match[1].split('/')[1]
  const valid = format === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : format === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : format === 'webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    : format === 'mp4' ? bytes.toString('ascii', 4, 8) === 'ftyp'
    : bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))
  if (!valid) throw new Error(`Reference content does not match ${match[1]}`)
  return { type, id, bytes, format }
}
const tools = [
  schema('member_status', '查看即梦官方 CLI 登录状态和会员账号，不调用方舟 API。'),
  schema('member_login', '开始即梦官方网页授权，返回官方 URL。'),
  schema('member_auth_wait', '等待本次网页授权并由官方 CLI 保存凭据。', { deviceCode: str }, ['deviceCode']),
  schema('member_models', '读取即梦会员视频模型目录。'),
  schema('member_prepare_video', '创建独立画布、上传参考图片或视频、保存草稿并报价，不提交生成。', { ...base, nodeId: str, updateId: str, uploadId: str, videoUploadId: str, title: str, model: str, prompt: str, duration: { type: 'number' }, aspectRatio: str, resolution: str, image: str, video: str }, ['canvasId', 'submitId', 'nodeId', 'updateId', 'accountId', 'model', 'prompt']),
  schema('member_submit_video', '仅在用户明确批准积分上限后提交已保存的节点。失败或超时后只查询原 submitId。', { ...base, nodeId: str, creditCeiling: { type: 'integer', minimum: 0 } }, ['canvasId', 'submitId', 'nodeId', 'accountId', 'creditCeiling']),
  schema('member_video_status', '只读查询原生成任务；成功后将视频下载到此任务输出目录。', base, ['canvasId', 'submitId', 'accountId'])
]

async function call(name, args) {
  if (name === 'member_status') {
    const status = data(await cli(['auth', 'status']))
    return { loggedIn: Boolean(status.loggedIn), version: status.version, ...(status.loggedIn ? { account: await account() } : {}) }
  }
  if (name === 'member_login') {
    const result = data(await cli(['auth', 'login', '--no-browser']))
    return { status: result.status, challenge: result.challenge }
  }
  if (name === 'member_auth_wait') {
    return data(await cli(['auth', 'wait', '--device-code', required(args.deviceCode, 'deviceCode'), '--timeout', '5m'], 310000))
  }
  if (name === 'member_models') {
    await account()
    const result = data(await cli(['model', 'ls', '--type', 'video', '--refresh']))
    return { items: result.items, staleFetchedAt: result.staleFetchedAt }
  }
  identities(args)
  await account(required(args.accountId, 'accountId'))
  const target = ['--project-id', args.canvasId]
  if (name === 'member_prepare_video') {
    if (!/^node_[0-9a-hjkmnp-tv-z]{10}$/.test(args.nodeId || '') || !uuid(args.updateId) || !uuid(args.uploadId)) throw new Error('Invalid node/update/upload identity')
    if (!Number.isFinite(args.duration) || args.duration < 3 || args.duration > 120) throw new Error('视频时长必须为 3 到 120 秒，且符合所选模型规格。')
    const model = required(args.model, 'model')
    const prompt = required(args.prompt, 'prompt')
    const references = [reference(args.image, 'image', args.uploadId), reference(args.video, 'video', args.videoUploadId)].filter(Boolean)
    if (new Set(references.map(ref => ref.id)).size !== references.length) throw new Error('Reference resource identities must be distinct')
    const directory = references.length ? required(process.env.JIMENG_OUTPUT_DIR, 'output directory') : ''
    // CLI dry-run checks the command shape before any remote draft or upload is created.
    const plan = ['node', 'create', 'video', ...target, '--node-id', args.nodeId, '--update-id', args.updateId, '--title', (args.title || '工作台视频').slice(0, 200), '--mode', args.video ? 'm2v' : args.image ? 'first_last_frame' : 't2v', '--model', model, '--prompt', prompt, '--duration', String(args.duration), '--ratio', args.aspectRatio || '16:9']
    if (args.resolution) plan.push('--resolution', args.resolution)
    for (const ref of references) plan.push('--ref', `res:${ref.id}`)
    data(await cli([...plan, '--dry-run']))
    const canvas = data(await cli(['canvas', 'create', (args.title || '工作台视频').slice(0, 200), ...target]))
    for (const ref of references) {
      await fs.mkdir(directory, { recursive: true })
      const file = path.join(directory, `reference-${ref.type}.${ref.format}`)
      await fs.writeFile(file, ref.bytes, { mode: 0o600 })
      const uploaded = data(await cli(['resource', 'upload', '--file', file, '--type', ref.type, '--resource-id', ref.id, ...target], 150000))
      if (uploaded.resourceId !== ref.id || uploaded.mediaType !== ref.type) throw new Error('Unexpected upload resource identity or media type')
      if (uploaded.sourceProjectId) plan.push('--resource-source', `${uploaded.resourceId}@${uploaded.sourceProjectId}`)
    }
    data(await cli(plan))
    const quote = data(await cli(['node', 'quote', '--node-id', args.nodeId, ...target]))
    if (!Number.isSafeInteger(quote.totalMaxCredits) || quote.totalMaxCredits < 0 || quote.confirmable === false) throw new Error('即梦暂时无法提供完整报价，请在官方画布核查。')
    return { canvasUrl: canvas.project?.webUrl || '', credits: quote.totalMaxCredits, status: 'awaiting_approval' }
  }
  if (name === 'member_submit_video') {
    if (!/^node_[a-zA-Z0-9_-]+$/.test(args.nodeId || '') || !Number.isSafeInteger(args.creditCeiling) || args.creditCeiling < 0) throw new Error('需要明确的积分上限。')
    const approved = data(await cli(['node', 'confirm', '--node-id', args.nodeId, '--credit-ceiling', String(args.creditCeiling), ...target]))
    // The opaque confirmation token stays in this process and never enters MCP output or job state.
    const result = data(await cli(['node', 'run', '--node-id', args.nodeId, '--submit-id', args.submitId, '--credit-token', required(approved.creditConfirmationToken, 'confirmation token'), ...target]))
    const item = result.items?.find(item => item.submitId === args.submitId)
    if (!item) throw new Error('即梦返回缺少原任务编号，请查询原任务。')
    return { state: item.state, submitId: args.submitId }
  }
  if (name === 'member_video_status') {
    const result = data(await cli(['operation', 'status', args.submitId, ...target]))
    const resources = result.resources || []
    if (resources.some(r => String(r.state).toLowerCase() === 'failed') || String(result.state).toLowerCase() === 'failed') return { status: 'failed', submitId: args.submitId }
    const resource = resources.find(r => String(r.state).toLowerCase() === 'succeeded')
    if (!resource) return { status: 'pending', state: result.state, submitId: args.submitId }
    const directory = required(process.env.JIMENG_OUTPUT_DIR, 'output directory')
    await fs.mkdir(directory, { recursive: true })
    const file = path.join(directory, 'result.mp4')
    data(await cli(['resource', 'download', resource.resourceId, ...target, '--output', file], 150000))
    return { status: 'ready', file, resourceId: resource.resourceId, submitId: args.submitId }
  }
  throw new Error('Unknown membership tool')
}
module.exports = { tools, call, cli }
