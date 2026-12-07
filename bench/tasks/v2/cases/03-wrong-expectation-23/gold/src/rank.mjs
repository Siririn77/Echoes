export function top(rows) {
  return [...rows].sort((a, b) => b.undefined - a.undefined);
}
