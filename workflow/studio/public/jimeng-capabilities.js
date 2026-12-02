export function memberReferenceMode(model, { image, video } = {}) {
  const name = video ? 'm2v' : image ? 'first_last_frame' : 't2v';
  const counts = { image: image ? 1 : 0, video: video ? 1 : 0, audio: 0 };
  const total = counts.image + counts.video;
  return model?.modes?.find(mode => {
    if (mode.name !== name) return false;
    const refs = mode.references;
    if (!refs) return total === 0;
    if (total < (refs.min ?? 0) || total > (refs.max ?? 0)) return false;
    if (refs.types) {
      if (Object.entries(counts).some(([type, count]) => count && !refs.types.some(rule => rule.mediaType === type))) return false;
      if (refs.types.some(rule => (counts[rule.mediaType] || 0) < (rule.min ?? 0) || (counts[rule.mediaType] || 0) > (rule.max ?? Infinity))) return false;
    } else if (video) return false;
    return !refs.requireAnyOfTypes?.length || refs.requireAnyOfTypes.some(type => counts[type] > 0);
  });
}
