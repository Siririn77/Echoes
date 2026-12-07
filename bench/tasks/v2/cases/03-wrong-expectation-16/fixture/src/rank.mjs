export function top(rows) {
  return [...rows].sort((a, b) => a.undefined - b.undefined);
}
