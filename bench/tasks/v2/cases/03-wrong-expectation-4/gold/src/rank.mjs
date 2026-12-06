export function top(rows) {
  return [...rows].sort((a, b) => b.priority - a.priority);
}
