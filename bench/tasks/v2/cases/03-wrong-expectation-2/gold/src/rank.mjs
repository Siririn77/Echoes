export function top(rows) {
  return [...rows].sort((a, b) => b.weight - a.weight);
}
