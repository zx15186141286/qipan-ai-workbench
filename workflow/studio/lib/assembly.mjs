import { HttpError } from './provider.mjs';
import { captionsFor } from './workflow.mjs';
import { audioRole } from '../public/assembly.js';

export function assemblyFor(value, shots, assets) {
  if (value == null) return null;
  const fail = message => { throw new HttpError(400, message); };
  if (!Array.isArray(value.shots) || value.shots.length !== shots.length) fail('采用清单与分镜数量不一致，请重新确认。');
  const pick = (id, kinds, shotId, role, required = false) => {
    if (!id && !required) return '';
    if (typeof id !== 'string' || !assets.some(a => a.id === id && kinds.includes(a.kind) && (a.shotId || '') === shotId && (!role || audioRole(a) === role))) fail('采用清单中的素材已失效或不属于对应镜头。');
    return id;
  };
  const entries = new Map(value.shots.map(entry => [entry?.shotId, entry]));
  if (entries.size !== shots.length) fail('采用清单包含重复镜头。');
  return {
    bgmId: pick(value.bgmId, ['audio'], '', 'music'),
    narrationId: pick(value.narrationId, ['audio'], '', 'voice'),
    shots: shots.map(shot => {
      const entry = entries.get(shot.id);
      if (!entry || !['timed', 'draft', 'none'].includes(entry.captionMode)) fail('采用清单的镜头或字幕来源无效。');
      const captions = entry.captionMode === 'timed' ? captionsFor(entry.captions) : [];
      if (entry.captionMode === 'timed' && !captions.length) fail('所选时间戳字幕为空。');
      return {
        shotId: shot.id, visualId: pick(entry.visualId, ['image', 'video'], shot.id, '', true),
        voiceId: pick(entry.voiceId, ['audio'], shot.id, 'voice'), sfxId: pick(entry.sfxId, ['audio'], shot.id, 'sfx'),
        captionMode: entry.captionMode, captions,
        captionsAudioAssetId: entry.captionMode === 'timed' && typeof entry.captionsAudioAssetId === 'string' ? entry.captionsAudioAssetId.slice(0, 80) : '',
        captionText: entry.captionMode === 'draft' && typeof entry.captionText === 'string' ? entry.captionText.slice(0, 10000) : '',
      };
    }),
  };
}

