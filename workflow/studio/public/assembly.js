export const audioRole = asset => asset.audioRole || asset.capability || (asset.shotId ? 'sfx' : 'music');

export function assemblyDraft(project) {
  const newest = (kind, shotId, role) => project.assets.findLast(a => a.kind === kind && (a.shotId || '') === shotId && (!role || audioRole(a) === role))?.id || '';
  return {
    bgmId: newest('audio', '', 'music'), narrationId: newest('audio', '', 'voice'),
    shots: project.shots.map(shot => ({
      shotId: shot.id, visualId: shot.selectedVisualId || newest('video', shot.id) || newest('image', shot.id),
      voiceId: newest('audio', shot.id, 'voice'), sfxId: newest('audio', shot.id, 'sfx'),
      captionMode: shot.captions?.length ? 'timed' : 'draft',
      captionsAudioAssetId: shot.captionsAudioAssetId || '',
      captions: structuredClone(shot.captions || []), captionText: shot.subtitle || shot.narration || '',
    })),
  };
}
