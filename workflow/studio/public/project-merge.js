const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Merge independent background updates; overlapping edits require explicit review.
export function mergeProject(base, local, remote) {
  const merge = (before, mine, theirs, key = '') => {
    if (equal(mine, before)) return structuredClone(theirs);
    if (equal(theirs, before) || equal(mine, theirs)) return structuredClone(mine);
    if (key === 'revision' || key === 'updatedAt') return theirs;
    if (key === 'reviews') return Object.fromEntries(['script', 'storyboard', 'assets'].map(k => [k, Boolean(mine?.[k] && theirs?.[k])]));
    if (key === 'shots' && [before, mine, theirs].every(Array.isArray) && equal(before.map(s => s.id), mine.map(s => s.id)) && equal(before.map(s => s.id), theirs.map(s => s.id))) return before.map((s, i) => merge(s, mine[i], theirs[i], s.id));
    if ([before, mine, theirs].every(v => v && typeof v === 'object' && !Array.isArray(v))) {
      return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(mine), ...Object.keys(theirs)])].map(k => [k, merge(before[k], mine[k], theirs[k], k)]));
    }
    throw new Error('后台结果与当前编辑存在冲突，当前输入已保留。请核对字幕或分镜后再保存。');
  };
  return merge(base, local, remote);
}
