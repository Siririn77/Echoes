export function top(rows) {
  return [...rows].sort((a, b) => a.priority - b.priority);
}
