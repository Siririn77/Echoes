export function top(rows) {
  return [...rows].sort((a, b) => a.weight - b.weight);
}
