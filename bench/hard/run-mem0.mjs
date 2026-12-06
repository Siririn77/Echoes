import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory } from '../competitors/node_modules/mem0ai/dist/oss/index.mjs';
import { buildHardCorpus, anchorsHash, queriesHash, corpusHash } from './scenarios.mjs';
import { HARD_BENCH } from './config.mjs';
import { preflightEmbeddings } from './preflight.mjs';
import { evaluateRows, groupMap, reportFor } from './metrics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');

function argValue(args, name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
  const prefixed = args.find((arg) => arg.startsWith(`--${name}=`));
  return prefixed ? prefixed.split('=').slice(1).join('=') : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const seed = Number(argValue(args, 'seed', 1));
  const mode = argValue(args, 'mode', 'vector') === 'hybrid' ? 'hybrid' : 'vector';
  const corpus = buildHardCorpus(seed);
  const groups = groupMap(corpus);

  const preflight = await preflightEmbeddings({
    base: HARD_BENCH.embeddingUrl,
    model: HARD_BENCH.embeddingModel,
    dim: HARD_BENCH.embeddingDim,
  });

  const userId = `hard-mem0-${seed}`;
  const statsUrl = (process.env.MEM0_EMBED_STATS_URL || HARD_BENCH.embeddingUrl).replace(/\/v1\/?$/, '');
  const storePath = path.join(os.tmpdir(), 'echoes-hard', `mem0-${mode}-${seed}.db`);
  const entityPath = storePath.replace(/\.db$/, '_entities.db');
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  for (const file of [storePath, entityPath]) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  }
  const resetStats = async () => {
    const response = await fetch(`${statsUrl}/stats/reset`, { method: 'POST' });
    if (!response.ok) throw new Error(`embedding stats reset failed: ${response.status}`);
  };
  const readStats = async () => {
    const response = await fetch(`${statsUrl}/stats`);
    if (!response.ok) throw new Error(`embedding stats read failed: ${response.status}`);
    return response.json();
  };

  const memory = new Memory({
    embedder: {
      provider: 'openai',
      config: {
        apiKey: process.env.BENCH_EMBED_KEY || 'local',
        baseURL: HARD_BENCH.embeddingUrl,
        model: HARD_BENCH.embeddingModel,
      },
    },
    vectorStore: { provider: 'memory', config: { dbPath: storePath } },
    llm: {
      provider: 'openai',
      config: { apiKey: process.env.BENCH_EMBED_KEY || 'local', baseURL: HARD_BENCH.embeddingUrl, model: 'unused' },
    },
    disableHistory: true,
  });

  const textToKey = new Map();
  await resetStats();
  for (const entry of corpus.memories) {
    const text = `${entry.title}\n${entry.body}`;
    let added;
    try {
      added = await memory.add(text, { userId, infer: false, metadata: { benchKey: entry.key } });
    } catch (error) {
      throw new Error(`mem0 add failed for ${entry.key}: ${error.message}`);
    }
    if (Array.isArray(added?.results) && added.results.length === 0) {
      throw new Error(`mem0 add returned no result for ${entry.key}`);
    }
    if (mode === 'vector' && textToKey.size === 0) {
      memory.vectorStore.keywordSearch = async () => null;
      memory.getEntityStore = async () => ({ search: async () => [] });
    }
    textToKey.set(text, entry.key);
  }
  const seedStats = await readStats();
  if (seedStats.errors !== 0) throw new Error(`embedding errors during seed: ${JSON.stringify(seedStats)}`);
  if (seedStats.inputs < corpus.memories.length) {
    throw new Error(`embedding inputs during seed ${seedStats.inputs} < ${corpus.memories.length}`);
  }

  const stored = await memory.getAll({ filters: { user_id: userId }, topK: corpus.memories.length * 2 });
  const storedKeys = new Set(stored.results.map((item) => item.metadata?.benchKey).filter(Boolean));
  if (storedKeys.size !== corpus.memories.length) {
    throw new Error(`mem0 stored ${storedKeys.size} unique memories of ${corpus.memories.length}`);
  }

  const results = new Map();
  const latencies = [];
  await resetStats();
  for (const query of corpus.queries) {
    const started = performance.now();
    let response;
    try {
      response = await memory.search(query.text, { filters: { user_id: userId }, topK: HARD_BENCH.limit, threshold: 0 });
    } catch (error) {
      throw new Error(`mem0 search failed for ${query.id}: ${error.message}`);
    }
    latencies.push(performance.now() - started);
    const keys = [];
    let chars = 0;
    for (const item of response.results || []) {
      const key = item.metadata?.benchKey || textToKey.get(item.memory);
      if (!key || keys.includes(key)) continue;
      keys.push(key);
      chars += String(item.memory || '').length;
    }
    results.set(query.id, { keys, chars });
  }
  const searchStats = await readStats();
  if (searchStats.errors !== 0) throw new Error(`embedding errors during search: ${JSON.stringify(searchStats)}`);
  if (searchStats.inputs < corpus.queries.length) {
    throw new Error(`embedding inputs during search ${searchStats.inputs} < ${corpus.queries.length}`);
  }

  const rows = evaluateRows({ corpus, results, groups });
  const report = reportFor({
    system: mode === 'vector' ? 'mem0-oss' : 'mem0-oss-hybrid',
    mode: mode === 'vector' ? 'vector-only (dense cosine), infer=false' : 'default search (dense + BM25 + entity boost), infer=false',
    seed,
    corpus,
    rows,
    latencies,
    extra: {
      embedding: {
        model: preflight.model,
        dim: preflight.dim,
        semanticActive: true,
        storedMemories: storedKeys.size,
        storedRows: stored.results.length,
        coverage: Number((storedKeys.size / corpus.memories.length).toFixed(4)),
        seedRequests: seedStats.requests,
        seedInputs: seedStats.inputs,
        searchRequests: searchStats.requests,
        searchInputs: searchStats.inputs,
        embeddingErrors: seedStats.errors + searchStats.errors,
      },
      hashes: {
        anchors: anchorsHash(corpus),
        queries: queriesHash(corpus),
        corpus: corpusHash(corpus),
      },
    },
  });

  const out = path.join(RESULTS, `hard-${mode === 'vector' ? 'mem0' : 'mem0-hybrid'}-seed-${seed}.json`);
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    process.stdout.write(
      `mem0 ${mode} seed ${seed}: recall@1 ${report.overall.recallAt1} recall@5 ${report.overall.recallAt5} `
      + `MRR ${report.overall.mrr} dup ${report.overall.duplicateRate} stale ${report.overall.staleRate} `
      + `multiHop ${report.overall.multiHopBothRate} ${report.latencyMs.mean}ms coverage ${report.embedding.coverage}\n`,
    );
  }
}

await main();
