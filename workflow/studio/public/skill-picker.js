import { skillCategories, skillCategory } from './skill-categories.js';

export function attachSkillPicker({ form, state, $, esc, icon, api, isVideo, onSelect }) {
  const host = document.createElement('div');
  host.className = 'generation-skill-picker';
  host.innerHTML = `<div class="row between"><div class="row"><button type="button" id="choose-generation-skill" aria-expanded="false" aria-controls="generation-skill-options">${icon('library')}选择 Skill</button><span id="generation-selected-skill" class="small-text muted">未选择</span></div><button type="button" class="quiet small" id="clear-generation-skill" hidden>${icon('x')}取消选用</button></div><div id="generation-skill-options" hidden><div class="skill-picker-filters"><div class="field"><label for="generation-skill-category">分类</label><select id="generation-skill-category"><option value="recommended">${isVideo ? '视频相关' : '图片相关'}</option><option value="all">全部分类</option>${skillCategories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div><div class="field"><label for="generation-skill-search">搜索 Skill</label><input type="search" id="generation-skill-search" placeholder="名称或说明"></div><button type="button" class="icon quiet" id="refresh-generation-skills" title="刷新 Skill 库" aria-label="刷新 Skill 库">${icon('refresh-cw')}</button></div><p id="generation-skill-error" class="job-error" role="alert"></p><div id="generation-skill-results" class="skill-picker-results"></div></div>`;
  form.prepend(host);
  const toggle = $('#choose-generation-skill');
  const panel = $('#generation-skill-options');
  const category = $('#generation-skill-category');
  const search = $('#generation-skill-search');
  let selectedId = '';
  const related = s => {
    const categories = isVideo ? ['视频制作', '动作特效', '剪辑合成', '视觉参考'] : ['图片生成', '视觉参考'];
    return categories.includes(skillCategory(s)) || s.stages?.some(i => (isVideo ? [6, 7, 9] : [4, 5]).includes(i));
  };
  function draw() {
    const query = search.value.trim().toLocaleLowerCase();
    const entries = (state.skillLibrary?.skills || []).filter(s => (category.value === 'all' || (category.value === 'recommended' ? related(s) : skillCategory(s) === category.value)) && `${s.name} ${s.description}`.toLocaleLowerCase().includes(query));
    $('#generation-skill-results').innerHTML = entries.map(s => `<div class="skill-picker-row"><div><div class="row"><strong>${esc(s.name)}</strong><span class="badge">${esc(skillCategory(s))}</span></div><p>${esc(s.description)}</p><details><summary>技能文档</summary><pre>${esc(s.source)}</pre></details></div><button type="button" class="${selectedId === s.id ? 'quiet' : 'primary'} small" data-pick-skill="${esc(s.id)}">${selectedId === s.id ? '已选用' : '选用'}</button></div>`).join('') || '<p class="small-text muted">当前分类下没有匹配的 Skill。</p>';
  }
  function select(skill) {
    selectedId = skill?.id || '';
    $('#generation-selected-skill').textContent = skill ? `${skill.name} · ${skillCategory(skill)}` : '未选择';
    $('#clear-generation-skill').hidden = !skill;
    if (!panel.hidden) draw();
  }
  toggle.addEventListener('click', () => { panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) draw(); });
  category.addEventListener('change', draw); search.addEventListener('input', draw);
  $('#generation-skill-results').addEventListener('click', event => {
    const target = event.target.closest('[data-pick-skill]'); if (!target) return;
    const skill = state.skillLibrary.skills.find(s => s.id === target.dataset.pickSkill); if (!skill) return;
    select(skill); panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); onSelect(skill); toggle.focus();
  });
  $('#clear-generation-skill').addEventListener('click', () => { select(null); onSelect(null); });
  $('#refresh-generation-skills').addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true;
    try { state.skillLibrary = await api('/api/skills'); $('#generation-skill-error').textContent = ''; draw(); }
    catch (error) { $('#generation-skill-error').textContent = error.message; }
    finally { button.disabled = false; }
  });
  return { select };
}
