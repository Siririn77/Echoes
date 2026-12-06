export function top(rows) {
  return [...rows].sort((a, b) => a.rating - b.rating);
}
