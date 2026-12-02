const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const trace = path.join(__dirname, 'calls.jsonl')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
const models = [{ model: 'seedance_2.5_flash', displayName: '即梦 Seedance 2.5 Flash', modes: ['t2v', 'first_last_frame', 'm2v'].map(name => ({ name, references: name === 'm2v' ? { min: 1, max: 20, types: [{ mediaType: 'image', min: 0, max: 10 }, { mediaType: 'video', min: 0, max: 5 }], requireAnyOfTypes: ['image', 'video'] } : { min: name === 't2v' ? 0 : 1, max: 1 }, flags: [{ flag: '--duration', min: 4, max: 30, step: 1 }, { flag: '--resolution', required: true, values: ['720p'], defaultValue: '720p' }] })) }]
models.push({ ...models[0], model: 'image-only', displayName: '无视频参考模型', modes: models[0].modes.filter(mode => mode.name !== 'm2v') })
readline.createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') return reply(msg.id, {})
  if (msg.method === 'tools/list') return reply(msg.id, { tools: [{ name: 'member_status' }, { name: 'member_prepare_video', inputSchema: { properties: fs.existsSync(path.join(__dirname, 'legacy-schema')) ? {} : { video: { type: 'string' }, videoUploadId: { type: 'string' } } } }] })
  if (msg.method !== 'tools/call') return
  const { name, arguments: args } = msg.params
  fs.appendFileSync(trace, JSON.stringify({ name, args }) + '\n')
  let result
  if (name === 'member_status') result = { loggedIn: true, account: { userId: 'test-account', displayName: '测试账号', isVip: true, availableCredits: '40' } }
  if (name === 'member_models') result = { items: models }
  if (name === 'member_prepare_video') {
    fs.mkdirSync(process.env.JIMENG_OUTPUT_DIR, { recursive: true })
    if (args.image) fs.writeFileSync(path.join(__dirname, 'reference-used'), 'yes')
    result = { status: 'awaiting_approval', credits: 12, canvasUrl: 'https://jimeng.jianying.com/' }
  }
  if (name === 'member_submit_video') {
    if (fs.existsSync(path.join(__dirname, 'lose-submit-response'))) return reply(msg.id, { isError: true, content: [{ type: 'text', text: 'private upstream response' }] })
    result = { state: 'accepted', submitId: args.submitId }
  }
  if (name === 'member_video_status') {
    const file = path.join(process.env.JIMENG_OUTPUT_DIR, 'result.mp4')
    const mp4 = Buffer.alloc(32); mp4.write('ftyp', 4)
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, mp4)
    result = { status: 'ready', file, resourceId: 'resource-test' }
  }
  reply(msg.id, { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] })
})
