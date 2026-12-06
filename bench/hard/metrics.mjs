export function groupMap(corpus) {
  const map = new Map();
  for (const memory of corpus.memories) if (memory.group) map.set(memory.key, memory.group);
  return map;
}

export function evaluateRows({ corpus, results, groups }) {
  const rows = [];
  for (const query of corpus.queries) {
    const ranked = results.get(query.id)?.keys || [];
    const top = ranked.slice(0, 5);
    const expectedGroups = new Set(query.expected.map((key) => groups.get(key) || key));
    const rankedGroups = new Set(top.map((key) => groups.get(key) || key));
    const retrievedGroups = [...expectedGroups].filter((group) => rankedGroups.has(group)).length;
    const duplicatePairs = query.group
      ? Math.max(0, ranked.filter((key) => groups.get(key) === query.group).length - 1)
      : 0;
    const staleRank = ranked.findIndex((key) => query.stale.includes(key));
    const freshRank = ranked.findIndex((key) => query.expected.includes(key));
    rows.push({
      id: query.id,
      category: query.category,
      ranked,
      recallAt1: recallAt(ranked, query.expected, 1),
      recallAt5: recallAt(ranked, query.expected, 5),
      groupRecallAt5: expectedGroups.size ? retrievedGroups / expectedGroups.size : null,
      mrr: mrr(ranked, query.expected),
      precisionAt5: precisionAt(ranked, query.expected, 5),
      duplicatePairs,
      staleExpected: query.stale.length > 0,
      staleHit: query.stale.some((key) => top.includes(key)),
      staleAboveFresh: query.stale.length > 0 && staleRank >= 0 && (freshRank < 0 || staleRank < freshRank),
      multiHopExpected: query.category === 'multi-hop',
      multiHopBoth: query.category === 'multi-hop' && query.expected.every((key) => top.includes(key)),
      chars: results.get(query.id)?.chars || 0,
    });
  }
  return rows;
}

export function recallAt(ranked, expected, k) {
  if (!expected.length) return null;
  const top = new Set(ranked.slice(0, k));
  return expected.filter((key) => top.has(key)).length / expected.length;
}

export function mrr(ranked, expected) {
  const wanted = new Set(expected);
  for (let index = 0; index < ranked.length; index += 1) {
    if (wanted.has(ranked[index])) return 1 / (index + 1);
  }
  return 0;
}

export function precisionAt(ranked, expected, k) {
  if (!expected.length) return null;
  const top = ranked.slice(0, k);
  if (!top.length) return 0;
  const wanted = new Set(expected);
  return top.filter((key) => wanted.has(key)).length / Math.min(k, top.length);
}

export function mean(values) {
  const present = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (!present.length) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

export function round(value, digits = 3) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

export function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

export function summarizeRows(rows) {
  const duplicateQueries = rows.filter((row) => row.duplicatePairs > 0).length;
  const staleRows = rows.filter((row) => row.staleExpected);
  const multiHopRows = rows.filter((row) => row.multiHopExpected);
  return {
    queries: rows.length,
    recallAt1: round(mean(rows.map((row) => row.recallAt1))),
    recallAt5: round(mean(rows.map((row) => row.recallAt5))),
    groupRecallAt5: round(mean(rows.map((row) => row.groupRecallAt5))),
    mrr: round(mean(rows.map((row) => row.mrr))),
    precisionAt5: round(mean(rows.map((row) => row.precisionAt5))),
    duplicatePairs: rows.reduce((sum, row) => sum + row.duplicatePairs, 0),
    duplicateRate: rows.length ? round(duplicateQueries / rows.length) : null,
    staleHits: staleRows.filter((row) => row.staleHit).length,
    staleRate: staleRows.length ? round(staleRows.filter((row) => row.staleHit).length / staleRows.length) : null,
    staleAboveFreshRate: staleRows.length
      ? round(staleRows.filter((row) => row.staleAboveFresh).length / staleRows.length)
      : null,
    multiHopBothRate: multiHopRows.length ? round(multiHopRows.filter((row) => row.multiHopBoth).length / multiHopRows.length) : null,
    charsPerQuery: round(mean(rows.map((row) => row.chars)), 1),
  };
}

export function reportFor({ system, mode, seed, corpus, rows, latencies, extra = {} }) {
  const byCategory = {};
  const categories = [...new Set(rows.map((row) => row.category))];
  for (const category of categories) {
    byCategory[category] = summarizeRows(rows.filter((row) => row.category === category));
  }
  return {
    system,
    mode,
    seed,
    corpus: {
      memories: corpus.memories.length,
      anchors: corpus.memories.filter((memory) => !memory.key.startsWith('distractor:')).length,
      queries: corpus.queries.length,
    },
    ...extra,
    overall: summarizeRows(rows),
    byCategory,
    latencyMs: {
      mean: round(mean(latencies), 1),
      p50: round(percentile(latencies, 0.5), 1),
      p95: round(percentile(latencies, 0.95), 1),
    },
    rows,
  };
}

export function aggregateSeeds(reports) {
  const metrics = [
    'recallAt1',
    'recallAt5',
    'groupRecallAt5',
    'mrr',
    'precisionAt5',
    'duplicateRate',
    'staleRate',
    'staleAboveFreshRate',
    'multiHopBothRate',
    'charsPerQuery',
  ];
  const overall = {};
  for (const metric of metrics) {
    const values = reports.map((report) => report.overall[metric]).filter((value) => typeof value === 'number');
    overall[metric] = {
      mean: round(mean(values)),
      min: values.length ? round(Math.min(...values)) : null,
      max: values.length ? round(Math.max(...values)) : null,
    };
  }
  const categories = {};
  for (const category of Object.keys(reports[0]?.byCategory || {})) {
    categories[category] = {};
    for (const metric of metrics) {
      const values = reports
        .map((report) => report.byCategory[category]?.[metric])
        .filter((value) => typeof value === 'number');
      categories[category][metric] = {
        mean: round(mean(values)),
        min: values.length ? round(Math.min(...values)) : null,
        max: values.length ? round(Math.max(...values)) : null,
      };
    }
  }
  const latency = {};
  for (const field of ['mean', 'p50', 'p95']) {
    const values = reports.map((report) => report.latencyMs[field]).filter((value) => typeof value === 'number');
    latency[field] = {
      mean: round(mean(values), 1),
      min: values.length ? round(Math.min(...values), 1) : null,
      max: values.length ? round(Math.max(...values), 1) : null,
    };
  }
  return { seeds: reports.map((report) => report.seed), overall, byCategory: categories, latencyMs: latency };
}
