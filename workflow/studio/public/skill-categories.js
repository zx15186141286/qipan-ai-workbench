export const skillCategories = ['视觉参考', '脚本分镜', '图片生成', '视频制作', '动作特效', '声音字幕', '剪辑合成', '工作流辅助', '其他'];

export function skillCategory(skill) {
  if (skillCategories.includes(skill.category)) return skill.category;
  const name = String(skill.name || '').toLowerCase();
  const stages = skill.stages || [];
  if (/setup-api|license|docs|配置|授权/.test(name)) return '工作流辅助';
  if (/caption|speech|audio|voice|tts|字幕|声音|配音/.test(name)) return '声音字幕';
  if (/niagara|action|effect|动作|特效/.test(name)) return '动作特效';
  if (/style-sampling|reverse-any-video|参考/.test(name)) return '视觉参考';
  if (/image|图片|生图/.test(name)) return '图片生成';
  if (/remotion|hyperframe|render|edit|studio|剪辑|合成/.test(name)) return '剪辑合成';
  if (/video|视频/.test(name) || stages.includes(6)) return '视频制作';
  if (stages.includes(7)) return '动作特效';
  if (stages.includes(4) || stages.includes(5)) return '图片生成';
  if (stages.includes(8)) return '声音字幕';
  if (stages.includes(9)) return '剪辑合成';
  if (stages.includes(1) || stages.includes(2)) return '脚本分镜';
  if (stages.includes(0)) return '视觉参考';
  return '其他';
}
