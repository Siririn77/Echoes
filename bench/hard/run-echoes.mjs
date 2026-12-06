import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../lib/db.mjs';
import { addMemory, importMemory, supersedeMemory } from '../../lib/store.mjs';
import { searchMemories, RRF_K } from '../../lib/search.mjs';
import { embedMemory, embeddingConfig, CHUNK_MAX_CHARS } from '../../lib/embeddings.mjs';
import { buildHardCorpus, anchorsHash, queriesHash, corpusHash, HARD_PROJECT } from './scenarios.mjs';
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
  const dedupe = argValue(args, 'dedupe', 'off') === 'on';
  const corpus = buildHardCorpus(seed);
  const groups = groupMap(corpus);

  const preflight = await preflightEmbeddings({
    base: HARD_BENCH.embeddingUrl,
    model: HARD_BENCH.embeddingModel,
    dim: HARD_BENCH.embeddingDim,
  });

  const config = embeddingConfig({
    enabled: true,
    provider: 'openai',
    url: HARD_BENCH.embeddingUrl,
    model: HARD_BENCH.embeddingModel,
    apiKeyEnv: 'BENCH_EMBED_KEY',
    timeoutMs: 30000,
    minSimilarity: HARD_BENCH.minSimilarity,
    scanLimit: HARD_BENCH.scanLimit,
  });

  const db = await openDatabase(':memory:');
  try {
    const keyToId = new Map();
    const idToKey = new Map();
    const embeddedIds = new Set();
    let merged = 0;
    let embedFailures = 0;

    for (const memory of corpus.memories) {
      let id;
      if (memory.key.startsWith('stale-old:')) {
        const imported = await importMemory(db, {
          body: memory.body,
          title: memory.title,
          kind: memory.kind,
          scope: memory.scope,
          projectId: memory.projectId || null,
          createdAt: memory.createdAt,
          trust: 'import',
        });
        id = imported.id;
      } else {
        const result = await addMemory(db, {
          body: memory.body,
          title: memory.title,
          kind: memory.kind,
          scope: memory.scope,
          projectId: memory.projectId || null,
          dedupe: dedupe ? true : false,
        });
        id = result.memory.id;
        if (result.mergedInto) merged += 1;
      }
      keyToId.set(memory.key, id);
      if (!idToKey.has(id)) idToKey.set(id, memory.key);

      if (!embeddedIds.has(id)) {
        const stored = await db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
        const dim = await embedMemory(db, { id, title: stored.title, body: stored.body }, config);
        if (dim) embeddedIds.add(id);
        else embedFailures += 1;
      }
    }

    if (embedFailures > 0) throw new Error(`embedding failed for ${embedFailures} stored memories`);

    const storedRows = Number((await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE status = 'active'").get()).n);
    const coveredRows = Number((await db.prepare(`SELECT COUNT(DISTINCT m.id) AS n FROM memories m
      JOIN embeddings e ON e.memory_id = m.id
      WHERE m.status = 'active' AND e.model = ?`).get(config.model)).n);
    const coverage = storedRows ? coveredRows / storedRows : 0;
    if (coverage < 1) throw new Error(`embedding coverage ${coveredRows}/${storedRows}`);

    for (const memory of corpus.memories) {
      if (!memory.supersedes) continue;
      const newer = keyToId.get(memory.key);
      const older = keyToId.get(memory.supersedes);
      if (newer && older) await supersedeMemory(db, older, newer);
    }

    const results = new Map();
    const latencies = [];
    for (const query of corpus.queries) {
      const started = performance.now();
      const found = await searchMemories(db, {
        query: query.text,
        limit: HARD_BENCH.limit,
        projectId: HARD_PROJECT,
        graphBoost: HARD_BENCH.graphBoost,
        ngramScanLimit: HARD_BENCH.ngramScanLimit,
        embeddings: config,
      });
      latencies.push(performance.now() - started);
      const keys = [];
      let chars = 0;
      for (const entry of found) {
        const key = idToKey.get(entry.memory.id);
        if (!key || keys.includes(key)) continue;
        keys.push(key);
        chars += entry.memory.title.length
          + (entry.snippet ? entry.snippet.length : Math.min(entry.memory.body.length, 401));
      }
      results.set(query.id, { keys, chars });
    }

    const rows = evaluateRows({ corpus, results, groups });
    const report = reportFor({
      system: 'echoes',
      mode: dedupe ? 'hybrid, dedupe on' : 'hybrid, dedupe off',
      seed,
      corpus,
      rows,
      latencies,
      extra: {
        merged,
        embedding: {
          model: preflight.model,
          dim: preflight.dim,
          semanticActive: true,
          storedMemories: storedRows,
          embeddedMemories: coveredRows,
          coverage: Number(coverage.toFixed(4)),
        },
        fusion: { k: RRF_K, chunkMaxChars: CHUNK_MAX_CHARS },
        hashes: {
          anchors: anchorsHash(corpus),
          queries: queriesHash(corpus),
          corpus: corpusHash(corpus),
        },
      },
    });

    const suffix = dedupe ? 'on' : 'off';
    const out = path.join(RESULTS, argValue(args, 'out', `hard-echoes-${suffix}-seed-${seed}.json`));
    fs.mkdirSync(RESULTS, { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    if (args.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      process.stdout.write(
        `echoes ${suffix} seed ${seed}: recall@1 ${report.overall.recallAt1} recall@5 ${report.overall.recallAt5} `
        + `MRR ${report.overall.mrr} dup ${report.overall.duplicateRate} stale ${report.overall.staleRate} `
        + `multiHop ${report.overall.multiHopBothRate} ${report.latencyMs.mean}ms coverage ${coverage} merged ${merged}\n`,
      );
    }
  } finally {
    await db.close();
  }
}

await main();
