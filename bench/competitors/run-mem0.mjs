import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory } from 'mem0ai/oss';
import { buildCorpus } from '../scenarios.mjs';
import { meanReciprocalRank, precisionAt, recallAt, round, summarize } from '../metrics.mjs';

const INFER = process.env.MEM0_INFER === '1';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'results', process.env.MEM0_OUT || (INFER ? 'mem0-infer.json' : 'mem0.json'));
const BASE = process.env.BENCH_EMBED_BASE || 'http://127.0.0.1:18081/v1';
const MODEL = process.env.BENCH_EMBED_MODEL || 'fast-multilingual-e5-large';
const LLM_BASE = process.env.MEM0_LLM_BASE || BASE;
const LLM_KEY = process.env.MEM0_LLM_KEY || process.env.BENCH_EMBED_KEY || 'local';
const LLM_MODEL = process.env.MEM0_LLM_MODEL || 'local';
const STATS_URL = process.env.MEM0_STATS_URL || '';
const LOG_PATH = process.env.MEM0_LOG || '';
const DUMP_PATH = process.env.MEM0_DUMP || '';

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
const userId = `echoes-bench-${Date.now()}`;
const memory = new Memory({
  embedder: {
    provider: 'openai',
    config: { apiKey: process.env.BENCH_EMBED_KEY || 'local', baseURL: BASE, model: MODEL },
  },
  vectorStore: { provider: 'memory', config: {} },
  llm: {
    provider: 'openai',
    config: { apiKey: LLM_KEY, baseURL: LLM_BASE, model: LLM_MODEL },
  },
  disableHistory: true,
});

if (STATS_URL) await fetch(`${STATS_URL}/stats/reset`, { method: 'POST' });

const textToKey = new Map();
const keyToGroup = new Map();
const log = LOG_PATH ? fs.createWriteStream(LOG_PATH, { flags: 'w' }) : null;
let addFailures = 0;
let emptyAdds = 0;
const seedStarted = performance.now();

for (const entry of corpus.memories) {
  const text = `${entry.title}\n${entry.body}`;
  const started = performance.now();
  try {
    const result = await memory.add(text, {
      userId,
      infer: INFER,
      metadata: { benchKey: entry.key },
    });
    const events = result?.results || [];
    if (INFER && events.length === 0) emptyAdds += 1;
    log?.write(`${JSON.stringify({ key: entry.key, ms: round(performance.now() - started, 1), events })}\n`);
    textToKey.set(text, entry.key);
    keyToGroup.set(entry.key, entry.key.endsWith(':duplicate-a') || entry.key.endsWith(':duplicate-b')
      ? entry.key.split(':')[0]
      : null);
  } catch (error) {
    addFailures += 1;
    log?.write(`${JSON.stringify({ key: entry.key, error: String(error?.message || error) })}\n`);
  }
}
log?.end();
const seedMs = performance.now() - seedStarted;
if (addFailures > 0) throw new Error(`${addFailures} memories could not be added to mem0`);

const stored = await memory.getAll({ filters: { user_id: userId }, topK: 1000 });
if (DUMP_PATH) {
  fs.writeFileSync(
    DUMP_PATH,
    `${JSON.stringify(
      stored.results.map((item) => ({ key: item.metadata?.benchKey, memory: item.memory })),
      null,
      2,
    )}\n`,
  );
}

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
    const key = item.metadata?.benchKey || textToKey.get(item.memory);
    if (!key || ranked.includes(key)) continue;
    ranked.push(key);
    resultChars += String(item.memory || '').length;
  }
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

function summarizeAll() {
  const overall = summarize(rows);
  overall.groupRecallAt5 = round(
    rows.reduce((sum, row) => sum + row.groupRecallAt5, 0) / Math.max(rows.length, 1),
  );
  return overall;
}

const overall = summarizeAll();
for (const category of Object.keys(byCategory)) {
  const subset = rows.filter((row) => row.category === category);
  byCategory[category].groupRecallAt5 = round(
    subset.reduce((sum, row) => sum + row.groupRecallAt5, 0) / Math.max(subset.length, 1),
  );
}

const llmStats = STATS_URL ? await (await fetch(`${STATS_URL}/stats`)).json() : null;

const report = {
  system: 'mem0-oss',
  mode: INFER ? 'default llm extraction (infer=true)' : 'vector-only, infer=false',
  model: MODEL,
  llm: INFER
    ? {
        model: LLM_MODEL,
        calls: llmStats?.calls ?? null,
        promptTokens: llmStats?.promptTokens ?? null,
        completionTokens: llmStats?.completionTokens ?? null,
        errors: llmStats?.errors ?? null,
      }
    : null,
  corpus: { memories: corpus.memories.length, queries: corpus.queries.length },
  storedMemories: stored.results.length,
  emptyAdds,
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
