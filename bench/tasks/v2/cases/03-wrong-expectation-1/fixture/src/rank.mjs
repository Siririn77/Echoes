export function top(rows) {
  return [...rows].sort((a, b) => a.score - b.score);
}
