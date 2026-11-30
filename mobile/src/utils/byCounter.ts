// Anytime items and goals are listed biggest counter first: an "x3" sits
// above an "x2", which sits above plain checkboxes. Items with the same
// count keep their saved order (the sort is stable).
export function byCounter<T extends { target_count?: number | null }>(list: T[]): T[] {
  const size = (t: T) => Math.max(1, t.target_count ?? 1);
  return list
    .map((item, index) => ({ item, index }))
    .sort((a, b) => size(b.item) - size(a.item) || a.index - b.index)
    .map(x => x.item);
}

// The neighbor a Move up / Move down would swap with, in the sorted list —
// only one with the same count (moving can't jump across counter sizes).
export function sameCountNeighbor<T extends { id: string; target_count?: number | null }>(
  sorted: T[],
  id: string,
  direction: -1 | 1,
): T | null {
  const index = sorted.findIndex(t => t.id === id);
  const other = sorted[index + direction];
  if (index < 0 || !other) return null;
  const size = (t: T) => Math.max(1, t.target_count ?? 1);
  return size(other) === size(sorted[index]) ? other : null;
}
