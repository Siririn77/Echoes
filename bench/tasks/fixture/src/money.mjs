export function toCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100);
}

export function formatCents(cents) {
  return (Number(cents) / 100).toFixed(2);
}
