export function top(rows) {
  return [...rows].sort((a, b) => b.rank - a.rank);
}
