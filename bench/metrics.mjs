export function recallAt(ranked, expected, k) {
  if (!expected || expected.length === 0) return null;
  const top = new Set(ranked.slice(0, k));
  let hits = 0;
  for (const id of expected) if (top.has(id)) hits += 1;
  return hits / expected.length;
}

export function precisionAt(ranked, expected, k) {
  if (!expected || expected.length === 0) return null;
  const wanted = new Set(expected);
  const top = ranked.slice(0, k);
  if (top.length === 0) return 0;
  const hits = top.filter((id) => wanted.has(id)).length;
  return hits / Math.min(k, top.length);
}

export function meanReciprocalRank(ranked, expected) {
  if (!expected || expected.length === 0) return null;
  const wanted = new Set(expected);
  for (let index = 0; index < ranked.length; index += 1) {
    if (wanted.has(ranked[index])) return 1 / (index + 1);
  }
  return 0;
}

export function mean(values) {
  const present = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

export function round(value, digits = 3) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

export function summarize(rows) {
  const duplicateQueries = rows.filter((row) => row.duplicatePairs > 0).length;
  return {
    queries: rows.length,
    recallAt1: round(mean(rows.map((row) => row.recallAt1))),
    recallAt5: round(mean(rows.map((row) => row.recallAt5))),
    mrr: round(mean(rows.map((row) => row.mrr))),
    precisionAt5: round(mean(rows.map((row) => row.precisionAt5))),
    duplicatePairs: rows.reduce((sum, row) => sum + row.duplicatePairs, 0),
    duplicateRate: rows.length > 0 ? round(duplicateQueries / rows.length) : null,
    staleHits: rows.reduce((sum, row) => sum + (row.staleHit ? 1 : 0), 0),
    staleRate: round(mean(rows.filter((row) => row.staleExpected).map((row) => (row.staleHit ? 1 : 0)))),
  };
}
