import { skillCategories, skillCategory } from './skill-categories.js';

export function createSkills(ctx) {
  const $$ = selector => [...document.querySelectorAll(selector)];
  const { state, $, esc, field, button, iconButton, api, showModal, modalError, render, toast, copy, confirmDialog } = ctx;
  async function load() { state.skillLibrary = await api('/api/skills'); }
  function view() {
    const library = state.skillLibrary || { skills: [], stages: [] };
    const grouped = library.skills.reduce((result, skill) => { const category = skillCategory(skill); (result[category] ||= []).push(skill); return result; }, {});
    return `<section class="skill-library"><div class="section-head"><h2>Skill 库</h2><div class="actions">${button('skills-refresh', '刷新', 'refresh-cw')}${button('skills-add', '导入 Skill', 'upload', 'primary')}</div></div><div class="skill-category-tabs" role="tablist"><button class="active" data-action="skills-category" data-category="all">全部 <span class="badge">${library.skills.length}</span></button>${skillCategories.filter(category => grouped[category]?.length).map(category => `<button data-action="skills-category" data-category="${esc(category)}">${esc(category)} <span class="badge">${grouped[category].length}</span></button>`).join('')}</div><div class="skill-list">${skillCategories.flatMap(category => (grouped[category] || []).map(s => `<article class="skill-entry" data-skill-category="${esc(category)}"><div class="section-head"><h3>${esc(s.name)}</h3><div class="row"><span class="badge category-badge">${esc(category)}</span><span class="badge ${s.builtin ? '' : 'green'}">${s.builtin ? '工作区技能' : '已导入'}</span></div></div><p>${esc(s.description)}</p><div class="row skill-stage-labels">${s.stages.map(i => `<span class="badge">${esc(library.stages[i])}</span>`).join('')}</div><div class="actions gap-top">${button('skills-read', '查看文档', 'book-open', 'quiet', `data-id="${esc(s.id)}"`)}${button('skills-copy', '复制协作指令', 'copy', 'quiet', `data-id="${esc(s.id)}"`)}${s.builtin ? '' : iconButton('skills-edit', '编辑 Skill', 'pencil', `data-id="${esc(s.id)}"`) + iconButton('skills-delete', '移除 Skill', 'trash-2', `data-id="${esc(s.id)}"`)}</div></article>`)).join('') || '<div class="empty">暂无 Skill</div>'}</div></section>`;
  }
  function editor(skill = {}) {
    showModal(skill.id ? '编辑 Skill' : '导入 Skill', `<form id="skill-form"><div class="fields"><div class="field full"><label for="skill-file">SKILL.md 文件</label><input id="skill-file" type="file" accept=".md,.txt,text/markdown,text/plain"></div>${field('名称', 'name', skill.name || '', { required: true })}${field('分类', 'category', skill.category || skillCategory(skill), { select: skillCategories })}${field('简洁说明', 'description', skill.description || '', { required: true })}<fieldset class="field full skill-stage-picker"><legend>适用阶段</legend>${state.skillLibrary.stages.map((name, i) => `<label><input type="checkbox" name="stages" value="${i}" ${skill.stages?.includes(i) ? 'checked' : ''}>${esc(name)}</label>`).join('')}</fieldset>${field('技能文档', 'source', skill.source || '', { textarea: true, full: true, required: true, rows: 10 })}</div></form>`, `${button('close-modal', '取消', '', 'quiet')}<button type="submit" form="skill-form" class="primary">保存 Skill</button>`, true);
    $('#skill-file').addEventListener('change', async event => {
      try {
        const file = event.target.files[0]; if (!file) return;
        if (file.size > 400000) throw new Error('Skill 文档不能超过 400 KB。');
        $('[name="source"]').value = await file.text();
        if (!$('[name="name"]').value) $('[name="name"]').value = file.name.replace(/\.(md|txt)$/i, '');
      } catch (error) { modalError(error); }
    });
    $('#skill-form').addEventListener('submit', async event => {
      event.preventDefault(); const submit = $('button[form="skill-form"]'); submit.disabled = true;
      try {
        const data = new FormData(event.target);
        await api('/api/skills', { method: 'POST', body: { id: skill.id, name: data.get('name'), category: data.get('category'), description: data.get('description'), source: data.get('source'), stages: data.getAll('stages').map(Number) } });
        await load(); $('#modal').close(); render(); toast('Skill 已保存到本地库');
      } catch (error) { modalError(error); } finally { submit.disabled = false; }
    });
  }
  async function handle(action, el) {
    const skill = state.skillLibrary?.skills.find(s => s.id === el.dataset.id);
    if (action === 'skills-refresh') { await load(); render(); }
    else if (action === 'skills-category') { $$('.skill-category-tabs button').forEach(button => button.classList.toggle('active', button === el)); const category = el.dataset.category; $$('.skill-entry').forEach(entry => { entry.hidden = category !== 'all' && entry.dataset.skillCategory !== category; }); }
    else if (action === 'skills-add') editor();
    else if (action === 'skills-edit' && skill) editor(skill);
    else if (action === 'skills-read' && skill) showModal(esc(skill.name), `<pre>${esc(skill.source)}</pre>`, button('close-modal', '关闭', 'x'), true);
    else if (action === 'skills-copy' && skill) await copy(skillTask(skill, state.project));
    else if (action === 'skills-delete' && skill) confirmDialog('移除 Skill', `从库中移除 ${skill.name}？`, async () => { await api(`/api/skills/${skill.id}`, { method: 'DELETE' }); await load(); render(); });
  }
  return { load, view, handle };
}

export function skillTask(skill, project, input = {}) {
  const shot = project?.shots.find(s => s.id === input.shotId);
  const asset = project?.assets.find(a => a.id === input.referenceAssetId);
  const video = project?.assets.find(a => a.id === input.sourceVideoAssetId);
  return `# 视频制作协作任务\n\nSkill: ${skill.name}\n项目: ${project?.title || '待指定'}\n镜头: ${shot?.scene || '项目公共素材'}\n目标: ${input.capability || '按技能制作'}\n时长: ${shot?.duration || project?.brief.duration || ''} 秒\n画幅: ${project?.brief.aspectRatio || ''}\n参考素材: ${asset ? `projects/${project.id}/${asset.path}` : '无'}\n源视频: ${video ? `projects/${project.id}/${video.path}` : '无'}\n\n## 素材标题\n${input.title || '未命名素材'}\n\n## 制作要求\n${input.prompt || project?.brief.idea || ''}\n\n## 技能文档\n${skill.source}\n\n## 执行说明\n请检查技能所需的脚本、依赖与素材是否齐备，再执行任务并返回实际产物。此文档不代表已经执行 Skill 或生成媒体。\n`;
}
