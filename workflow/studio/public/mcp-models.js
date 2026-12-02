// Model IDs and modes observed in the installed MCP tool schemas, 2026-11-25.
const videoKinds = ['video', 'action', 'effects'];
export const hailuoModels = [
  { id: 'MiniMax-H3-Image', name: 'MiniMax H3 Image', kind: 'image', reference: true },
  { id: 'image-01', name: 'MiniMax Image 01', kind: 'image', reference: false },
  ...['MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-02', 'T2V-01', 'T2V-01-Director', 'I2V-01', 'I2V-01-Director', 'I2V-01-live'].map(id => ({ id, name: id, kind: 'video', text: !id.startsWith('I2V'), reference: !id.startsWith('T2V'), version: '6 / 10 秒；01 系列 6 秒' })),
  { id: 'speech-2.8-hd', name: 'Speech 2.8 HD', kind: 'voice' },
];
export const viduModels = [
  ...[['3.1', 'Vidu Q2 Image'], ['3.2_fast_m', '全能 Q3 Fast'], ['3.2_pro_m', '全能 Q3 Pro'], ['3.2_image_2', '全能 Image 2'], ['3.2_image_2_5_fast', '全能 Image 2.5 Fast'], ['3.2_image_2_5_pro', '全能 Image 2.5 Pro']].map(([id, name]) => ({ id, name, kind: 'image', reference: true })),
  ...[
    ['3.0', 'Vidu Q1', 5, 5, true, 'img2video'],
    ['3.1', 'Vidu Q2', 2, 8, true, 'img2video'],
    ['3.1_pro', 'Vidu Q2 Pro', 2, 8, false, 'character2video'],
    ['3.2', 'Vidu Q3', 1, 16, true, 'img2video'],
    ['3.2_a', '全能 Video Pro', 4, 15, true, 'img2video'],
    ['3.4', 'Vidu Q4', 3, 16, false, 'img2video'],
    ['viduq3.1-drama-std', 'Vidu Q3.1 Drama', 4, 30, true, 'character2video'],
    ['viduq2-drama-std', 'Wan 3', 2, 30, true, 'img2video'],
  ].map(([id, name, minDuration, maxDuration, text, imageType]) => ({ id, name, kind: 'video', minDuration, maxDuration, text, reference: true, imageType, version: `${minDuration}–${maxDuration} 秒${text ? '' : ' · 需要参考图'}` })),
];
export function mcpModels(profile) {
  const kind = videoKinds.includes(profile?.capability) ? 'video' : profile?.capability;
  return (profile?.protocol === 'hailuo-mcp' ? hailuoModels : profile?.protocol === 'vidu-mcp' ? viduModels : []).filter(m => m.kind === kind);
}
