import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../lib/db.mjs';
import { addMemory, supersedeMemory } from '../../lib/store.mjs';
import { searchMemories } from '../../lib/search.mjs';
import { embedMemory, embeddingConfig } from '../../lib/embeddings.mjs';
import { buildCorpus } from '../scenarios.mjs';
import { meanReciprocalRank, precisionAt, recallAt, round, summarize } from '../metrics.mjs';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'results', 'echoes-semantic.json');
const BASE = process.env.BENCH_EMBED_BASE || 'http://127.0.0.1:18081/v1';
const MODEL = process.env.BENCH_EMBED_MODEL || 'fast-multilingual-e5-large';
const KEY = process.env.BENCH_EMBED_KEY || 'local';

const config = embeddingConfig({
  enabled: true,
  provider: 'openai',
  url: BASE,
  model: MODEL,
  apiKeyEnv: 'BENCH_EMBED_KEY',
  timeoutMs: 30000,
  minSimilarity: 0.2,
  scanLimit: 5000,
});

function duplicatePairs(ranked, keyToGroup) {
  const counts = new Map();
  for (const key of ranked) {
    const group = keyToGroup.get(key);
    if (!group) continue;
    counts.set(group, (counts.get(group) || 0) + 1);
  }
  let pairs = 0;
  for (const count of counts.values()) pairs += Math.max(0, count - 1);
  return pairs;
}

function groupOf(key) {
  return key.replace(/:(duplicate-[ab])$/, ':duplicate');
}

function p95(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
}

const corpus = buildCorpus();
const db = await openDatabase(':memory:');
try {
  const keyToId = new Map();
  const keyToGroup = new Map();
  let embedFailures = 0;
  const seedStarted = performance.now();
  for (const entry of corpus.memories) {
    const { memory } = await addMemory(db, {
      body: entry.body,
      title: entry.title,
      kind: 'fact',
      scope: 'global',
      importance: entry.importance,
      dedupe: false,
    });
    keyToId.set(entry.key, memory.id);
    keyToGroup.set(entry.key, entry.key.endsWith(':duplicate-a') || entry.key.endsWith(':duplicate-b')
      ? entry.key.split(':')[0]
      : null);
    const embedded = await embedMemory(db, memory, config);
    if (!embedded) embedFailures += 1;
  }
  const seedMs = performance.now() - seedStarted;
  if (embedFailures > 0) throw new Error(`${embedFailures} memories could not be embedded`);
  for (const query of corpus.queries) {
    if (!query.stale || query.stale.length === 0) continue;
    const older = keyToId.get(query.stale[0]);
    const newer = keyToId.get(query.expected[0]);
    if (older && newer) await supersedeMemory(db, older, newer);
  }

  const idToKey = new Map([...keyToId.entries()].map(([key, id]) => [id, key]));
  const rows = [];
  const latencies = [];
  let resultChars = 0;

  for (const query of corpus.queries) {
    const started = performance.now();
    const results = await searchMemories(db, {
      query: query.text,
      limit: 5,
      graphBoost: false,
      ngramScanLimit: 400,
      embeddings: config,
    });
    latencies.push(performance.now() - started);
    const ranked = results.map((entry) => idToKey.get(entry.memory.id)).filter(Boolean);
    resultChars += results.reduce((sum, entry) => sum + entry.memory.body.length, 0);
    const expectedGroups = new Set(query.expected.map(groupOf));
    const rankedGroups = new Set(ranked.slice(0, 5).map(groupOf));
    rows.push({
      category: query.category,
      recallAt1: recallAt(ranked, query.expected, 1),
      recallAt5: recallAt(ranked, query.expected, 5),
      groupRecallAt5: [...expectedGroups].some((group) => rankedGroups.has(group)) ? 1 : 0,
      mrr: meanReciprocalRank(ranked, query.expected),
      precisionAt5: precisionAt(ranked, query.expected, 5),
      duplicatePairs: duplicatePairs(ranked, keyToGroup),
      staleExpected: Boolean(query.stale?.length),
      staleHit: Boolean(query.stale && ranked.some((key) => query.stale.includes(key))),
    });
  }

  const byCategory = {};
  for (const category of [...new Set(rows.map((row) => row.category))]) {
    byCategory[category] = summarize(rows.filter((row) => row.category === category));
  }

  const overall = summarize(rows);
  overall.groupRecallAt5 = round(
    rows.reduce((sum, row) => sum + row.groupRecallAt5, 0) / Math.max(rows.length, 1),
  );
  for (const category of Object.keys(byCategory)) {
    const subset = rows.filter((row) => row.category === category);
    byCategory[category].groupRecallAt5 = round(
      subset.reduce((sum, row) => sum + row.groupRecallAt5, 0) / Math.max(subset.length, 1),
    );
  }

  const report = {
    system: 'echoes',
    mode: 'hybrid lexical + vector',
    model: MODEL,
    corpus: { memories: corpus.memories.length, queries: corpus.queries.length },
    seedMs: round(seedMs, 1),
    overall,
    byCategory,
    latencyMs: {
      mean: round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length, 1),
      p95: round(p95(latencies), 1),
    },
    averageResultChars: round(resultChars / corpus.queries.length, 1),
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  await db.close();
}
