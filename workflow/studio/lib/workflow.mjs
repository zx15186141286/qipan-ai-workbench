import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { HttpError } from './provider.mjs';

export const stageNames = ['参考与简报', '脚本', '分镜', '制片审核', '主体参考', '首帧确认', '视频生成', '动作与特效', '声音与字幕', '剪辑合成', '交付复盘'];
export const skillStages = {
  'style-sampling': [0, 1], 'reverse-any-video': [0], hyperframes: [1, 2, 9],
  'hyperframes-cli': [9], 'hyperframes-registry': [9], 'remotion-best-practices': [9],
  'remotion-create': [9], 'remotion-markup': [9], 'remotion-captions': [8, 9],
  'remotion-render': [9, 10], 'remotion-studio': [9], 'remotion-docs': [9],
  'remotion-license': [10], 'text-to-speech': [8], 'speech-to-text': [8],
  'setup-api-key': [0, 8], 'media-use': [4, 6, 8], 'niagara-json-generator': [7],
};
const fail = message => { throw new HttpError(400, message); };
export function productionFor(input, brief, legacy = false) {
  const base = legacy ? 720 : 1080;
  const sizes = { '9:16': [base, base * 16 / 9], '16:9': [base * 16 / 9, base], '1:1': [base, base], '4:3': [base * 4 / 3, base], '3:4': [base, base * 4 / 3] };
  const [width, height] = sizes[brief?.aspectRatio] || sizes['9:16'];
  const value = { width, height, fps: legacy ? 30 : 24, bitrateMbps: 8, ...input };
  const result = {};
  for (const [key, min, max] of [['width', 256, 4096], ['height', 256, 4096], ['fps', 1, 60], ['bitrateMbps', 1, 100]]) {
    const n = Number(value[key]);
    if (!Number.isFinite(n) || n < min || n > max || (key !== 'bitrateMbps' && !Number.isInteger(n)) || (['width', 'height'].includes(key) && n % 2)) fail(`Invalid production ${key}. Dimensions must be even integers.`);
    result[key] = n;
  }
  return result;
}

export function workflowFor(input = {}) {
  const stages = stageNames.map((_, index) => {
    const s = input.stages?.[index] || {};
    return { status: ['todo', 'working', 'review', 'done'].includes(s.status) ? s.status : 'todo', notes: String(s.notes || '').slice(0, 10000) };
  });
  const budget = Number(input.budget || 0);
  if (!Number.isFinite(budget) || budget < 0 || budget > 1e8) fail('Invalid budget.');
  if (input.costs && (!Array.isArray(input.costs) || input.costs.length > 1000)) fail('Invalid cost ledger.');
  const costs = (input.costs || []).map(c => {
    const amount = Number(c.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e8) fail('Invalid cost amount.');
    return { label: String(c.label || '').slice(0, 200), amount };
  });
  return { stages, budget, currency: String(input.currency || 'CNY').slice(0, 10), costs };
}

export function validateSelections(shots, assets) {
  for (const shot of shots) for (const [key, kinds] of [['subjectAssetId', ['image']], ['firstFrameAssetId', ['image']], ['selectedVisualId', ['image', 'video']]]) {
    if (!shot[key]) continue;
    if (!assets.some(a => a.id === shot[key] && kinds.includes(a.kind) && (key !== 'selectedVisualId' || a.shotId === shot.id))) fail(`Invalid locked asset for ${shot.id}.`);
  }
}
export function assertAssetUnlocked(project, id) {
  if ([project.assembly?.bgmId, project.assembly?.narrationId, ...(project.assembly?.shots || []).flatMap(s => [s.visualId, s.voiceId, s.sfxId])].includes(id)) throw new HttpError(409, '该素材已列入成片采用清单，请先修改或解除清单，再移动或删除素材。');
  if (project.shots.some(s => ['subjectAssetId', 'firstFrameAssetId', 'selectedVisualId'].some(k => s[k] === id))) throw new HttpError(409, '请先解除分镜中的素材锁定，再移动或删除该素材。');
}

export function captionsFor(input) {
  if (!Array.isArray(input) || input.length > 20000) fail('Invalid captions.');
  return input.map(c => {
    const startMs = Number(c.startMs), endMs = Number(c.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs > 600000) fail('Invalid caption timing.');
    return { text: String(c.text || '').slice(0, 10000), startMs, endMs, timestampMs: null, confidence: null };
  }).sort((a, b) => a.startMs - b.startMs);
}

export async function workflowCatalog(workspace) {
  const root = path.resolve(workspace, '..', '.agents', 'skills');
  const skills = await Promise.all(Object.entries(skillStages).map(async ([name, stages]) => {
    try { const source = await readFile(path.join(root, name, 'SKILL.md'), 'utf8'); return { name, stages, installed: true, source: source.slice(0, 100000) }; }
    catch { return { name, stages, installed: false, source: '' }; }
  }));
  return { stages: stageNames, skills };
}
