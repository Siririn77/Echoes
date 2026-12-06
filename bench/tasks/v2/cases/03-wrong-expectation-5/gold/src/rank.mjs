export function top(rows) {
  return [...rows].sort((a, b) => b.rating - a.rating);
}
