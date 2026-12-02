import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';
import { HttpError } from './provider.mjs';
import { workflowCatalog } from './workflow.mjs';
import { skillCategories as categories, skillCategory } from '../public/skill-categories.js';

export function createSkillLibrary({ workspace, atomic, readJson }) {
  const filename = path.join(workspace, 'workflow', 'skill-library.json');
  const read = () => readJson(filename, []);
  async function list() {
    const catalog = await workflowCatalog(workspace);
    const builtins = catalog.skills.filter(s => s.installed).map(s => ({ ...s, id: `builtin-${s.name}`, builtin: true, ...metadata(s.source, s.name, s.stages) }));
    const imported = (await read()).map(s => ({ ...s, category: skillCategory(s) }));
    return { skills: [...builtins, ...imported], stages: catalog.stages, categories };
  }
  async function save(input) {
    if (typeof input.source !== 'string' || !input.source.trim() || input.source.length > 100000) throw new HttpError(400, 'Skill 文档需为非空文本，最多 100000 字符。');
    const stages = input.stages ?? [];
    if (!Array.isArray(stages) || stages.some(s => !Number.isInteger(s) || s < 0 || s > 10)) throw new HttpError(400, '请选择有效的制作阶段。');
    const meta = metadata(input.source, input.name || '未命名 Skill', stages);
    if (input.category !== undefined && !categories.includes(input.category)) throw new HttpError(400, '请选择有效的 Skill 分类。');
    const entries = await read();
    if (input.id && !entries.some(s => s.id === input.id)) throw new HttpError(404, '此 Skill 不存在或为只读技能。');
    if (!input.id && entries.length >= 100) throw new HttpError(400, 'Skill 库最多保存 100 项。');
    const category = categories.includes(input.category) ? input.category : meta.category;
    const skill = { id: input.id || randomUUID(), name: String(input.name || meta.name).trim().slice(0, 100), description: String(input.description || meta.description).trim().slice(0, 500), category, source: input.source, stages: [...new Set(stages)], builtin: false, installed: true, updatedAt: new Date().toISOString() };
    await atomic(filename, JSON.stringify([...entries.filter(s => s.id !== skill.id), skill], null, 2));
    return skill;
  }
  async function remove(id) {
    const entries = await read();
    if (!entries.some(s => s.id === id)) throw new HttpError(404, '只能移除本库导入的 Skill。');
    await atomic(filename, JSON.stringify(entries.filter(s => s.id !== id), null, 2));
  }
  return { list, save, remove };
}

function metadata(source, fallback, stages = []) {
  let front = {};
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (match) { try { front = parse(match[1], { maxAliasCount: 10 }) || {}; } catch { /* Keep malformed front matter readable as source. */ } }
  const name = typeof front.name === 'string' ? front.name.slice(0, 100) : fallback;
  return { name, description: typeof front.description === 'string' ? front.description.slice(0, 500) : '制作技能，详情见文档。', category: skillCategory({ name, stages, category: front.category }) };
}
