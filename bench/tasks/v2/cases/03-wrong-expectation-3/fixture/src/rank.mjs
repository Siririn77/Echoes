export function top(rows) {
  return [...rows].sort((a, b) => a.rank - b.rank);
}
