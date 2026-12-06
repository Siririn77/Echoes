import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from '../lib/db.mjs';
import { addMemory, supersedeMemory } from '../lib/store.mjs';
import { searchMemories } from '../lib/search.mjs';
import { buildSessionStartContext } from '../lib/inject.mjs';
import { DEFAULT_CONFIG } from '../lib/config.mjs';
import { buildCorpus } from './scenarios.mjs';
import { meanReciprocalRank, precisionAt, recallAt, round, summarize } from './metrics.mjs';

const RESULTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');

async function seed(db, memories) {
  const keyToId = new Map();
  const keyToGroup = new Map();
  for (const entry of memories) {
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
  }
  return { keyToId, keyToGroup };
}

function duplicatePairs(rankedKeys, keyToGroup) {
  const counts = new Map();
  for (const key of rankedKeys) {
    const group = keyToGroup.get(key);
    if (!group) continue;
    counts.set(group, (counts.get(group) || 0) + 1);
  }
  let pairs = 0;
  for (const count of counts.values()) pairs += Math.max(0, count - 1);
  return pairs;
}

export async function runBench({ db, corpus = buildCorpus(), limit = 5, config = DEFAULT_CONFIG, embeddings = null } = {}) {
  const { keyToId, keyToGroup } = await seed(db, corpus.memories);
  for (const query of corpus.queries) {
    if (!query.stale || query.stale.length === 0) continue;
    const older = keyToId.get(query.stale[0]);
    const newer = keyToId.get(query.expected[0]);
    if (older && newer) await supersedeMemory(db, older, newer);
  }
  const idToKey = new Map([...keyToId.entries()].map(([key, id]) => [id, key]));

  async function evaluate(mode) {
    const rows = [];
    for (const query of corpus.queries) {
      const results = await searchMemories(db, {
        query: query.text,
        limit,
        graphBoost: false,
        ngramScanLimit: 400,
        embeddings: mode,
      });
      const ranked = results.map((entry) => idToKey.get(entry.memory.id)).filter(Boolean);
      rows.push({
        text: query.text,
        category: query.category,
        ranked,
        recallAt1: recallAt(ranked, query.expected, 1),
        recallAt5: recallAt(ranked, query.expected, 5),
        mrr: meanReciprocalRank(ranked, query.expected),
        precisionAt5: precisionAt(ranked, query.expected, 5),
        duplicatePairs: duplicatePairs(ranked, keyToGroup),
        staleExpected: Boolean(query.stale && query.stale.length > 0),
        staleHit: Boolean(query.stale && ranked.some((key) => query.stale.includes(key))),
      });
    }
    return rows;
  }

  const rows = await evaluate(false);
  const semanticRows = embeddings?.enabled ? await evaluate(embeddings) : null;

  const byCategory = {};
  for (const category of [...new Set(rows.map((row) => row.category))]) {
    byCategory[category] = summarize(rows.filter((row) => row.category === category));
  }
  const byCategorySemantic = {};
  if (semanticRows) {
    for (const category of [...new Set(semanticRows.map((row) => row.category))]) {
      byCategorySemantic[category] = summarize(semanticRows.filter((row) => row.category === category));
    }
  }

  const built = await buildSessionStartContext(db, {
    sessionId: 'bench',
    projectId: null,
    config,
  });
  const chars = built.context?.length || 0;

  return {
    generatedAt: new Date().toISOString(),
    corpus: {
      topics: new Set(corpus.memories.map((entry) => entry.key.split(':')[0])).size,
      memories: corpus.memories.length,
      queries: corpus.queries.length,
    },
    modes: {
      none: { recallAt1: 0, recallAt5: 0, mrr: 0, precisionAt5: 0, duplicatePairs: 0, staleRate: null },
      lexical: summarize(rows),
      semantic: semanticRows ? summarize(semanticRows) : null,
    },
    byCategory,
    byCategorySemantic: semanticRows ? byCategorySemantic : null,
    tokens: {
      sessionStartChars: chars,
      estimatedTokens: round(chars / 3.6, 1),
    },
  };
}

export function formatMarkdown(report) {
  const lines = [];
  lines.push('# Echoes benchmark');
  lines.push('');
  lines.push(`Corpus: ${report.corpus.topics} topics, ${report.corpus.memories} memories, ${report.corpus.queries} queries.`);
  lines.push('');
  lines.push('| Mode | recall@1 | recall@5 | MRR | precision@5 | duplicate rate | stale rate |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const mode of ['none', 'lexical', 'semantic']) {
    const row = report.modes[mode];
    if (!row) continue;
    lines.push(`| ${mode} | ${row.recallAt1 ?? '-'} | ${row.recallAt5 ?? '-'} | ${row.mrr ?? '-'} | ${row.precisionAt5 ?? '-'} | ${row.duplicateRate ?? '-'} | ${row.staleRate ?? '-'} |`);
  }
  lines.push('');
  lines.push('| Category | queries | recall@1 | recall@5 | MRR |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const [category, row] of Object.entries(report.byCategory)) {
    lines.push(`| ${category} | ${row.queries} | ${row.recallAt1 ?? '-'} | ${row.recallAt5 ?? '-'} | ${row.mrr ?? '-'} |`);
  }
  if (report.byCategorySemantic) {
    lines.push('');
    lines.push('| Category (semantic) | queries | recall@1 | recall@5 | MRR |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const [category, row] of Object.entries(report.byCategorySemantic)) {
      lines.push(`| ${category} | ${row.queries} | ${row.recallAt1 ?? '-'} | ${row.recallAt5 ?? '-'} | ${row.mrr ?? '-'} |`);
    }
  }
  lines.push('');
  lines.push(`Session-start context: ${report.tokens.estimatedTokens} estimated tokens (${report.tokens.sessionStartChars} chars).`);
  lines.push('');
  lines.push('`none` is the same corpus with no memory retrieval. `lexical` is the built-in FTS/trigram path. `semantic` requires an embedding provider.');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const { loadConfig } = await import('../lib/config.mjs');
  const { embeddingConfig } = await import('../lib/embeddings.mjs');
  const embeddings = args.has('--semantic')
    ? embeddingConfig({ ...loadConfig().embeddings, enabled: true })
    : null;
  const db = await openDatabase(':memory:');
  try {
    const report = await runBench({ db, embeddings });
    if (args.has('--json')) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatMarkdown(report));
    }
    if (args.has('--write')) {
      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(RESULTS_DIR, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`);
      fs.writeFileSync(path.join(RESULTS_DIR, 'README.md'), formatMarkdown(report));
    }
  } finally {
    await db.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
