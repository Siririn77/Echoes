import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory } from 'mem0ai/oss';
import { buildCorpus } from '../scenarios.mjs';
import { meanReciprocalRank, precisionAt, recallAt, round, summarize } from '../metrics.mjs';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'results', 'mem0.json');
const BASE = process.env.BENCH_EMBED_BASE || 'http://127.0.0.1:18081/v1';
const MODEL = process.env.BENCH_EMBED_MODEL || 'fast-multilingual-e5-large';
const LLM = process.env.MEM0_LLM_MODEL || 'local';
const KEY = process.env.BENCH_EMBED_KEY || 'local';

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

function p95(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
}

const corpus = buildCorpus();
const userId = `echoes-bench-${Date.now()}`;
const memory = new Memory({
  embedder: {
    provider: 'openai',
    config: { apiKey: KEY, baseURL: BASE, model: MODEL },
  },
  vectorStore: { provider: 'memory', config: {} },
  llm: {
    provider: 'openai',
    config: { apiKey: KEY, baseURL: BASE, model: LLM },
  },
  disableHistory: true,
});

const textToKey = new Map();
const keyToGroup = new Map();
let addFailures = 0;

for (const entry of corpus.memories) {
  const text = `${entry.title}\n${entry.body}`;
  try {
    await memory.add(text, { userId, infer: false });
    textToKey.set(text, entry.key);
    keyToGroup.set(entry.key, entry.key.endsWith(':duplicate-a') || entry.key.endsWith(':duplicate-b')
      ? entry.key.split(':')[0]
      : null);
  } catch {
    addFailures += 1;
  }
}
if (addFailures > 0) throw new Error(`${addFailures} memories could not be added to mem0`);

const rows = [];
const latencies = [];
let resultChars = 0;

for (const query of corpus.queries) {
  const started = performance.now();
  const response = await memory.search(query.text, {
    filters: { user_id: userId },
    topK: 5,
    threshold: 0,
  });
  latencies.push(performance.now() - started);
  const ranked = [];
  for (const item of response.results || []) {
    const key = textToKey.get(item.memory);
    if (!key || ranked.includes(key)) continue;
    ranked.push(key);
    resultChars += String(item.memory || '').length;
  }
  rows.push({
    category: query.category,
    recallAt1: recallAt(ranked, query.expected, 1),
    recallAt5: recallAt(ranked, query.expected, 5),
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

const report = {
  system: 'mem0-oss',
  mode: 'vector-only, infer=false',
  model: MODEL,
  corpus: { memories: corpus.memories.length, queries: corpus.queries.length },
  overall: summarize(rows),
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
