export function top(rows) {
  return [...rows].sort((a, b) => b.score - a.score);
}
