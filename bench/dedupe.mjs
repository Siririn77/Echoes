import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from '../lib/db.mjs';
import { addMemory } from '../lib/store.mjs';
import { searchMemories } from '../lib/search.mjs';
import { buildCorpus } from './scenarios.mjs';
import { round } from './metrics.mjs';

const RESULTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');

function groupOf(key) {
  return key.replace(/:(duplicate-[ab])$/, ':duplicate');
}

export async function runDedupeBench({ db, corpus = buildCorpus(), limit = 5 } = {}) {
  const keyToId = new Map();
  let merged = 0;
  for (const entry of corpus.memories) {
    const result = await addMemory(db, {
      body: entry.body,
      title: entry.title,
      kind: 'fact',
      scope: 'global',
      importance: entry.importance,
    });
    if (result.mergedInto) merged += 1;
    keyToId.set(entry.key, result.memory.id);
  }

  const active = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE status = 'active'").get();
  const idToKey = new Map();
  for (const [key, id] of keyToId) if (!idToKey.has(id)) idToKey.set(id, key);

  const duplicateQueries = corpus.queries.filter((query) => query.category === 'duplicate');
  const rows = [];
  for (const query of duplicateQueries) {
    const results = await searchMemories(db, { query: query.text, limit, graphBoost: false, embeddings: false });
    const ranked = results.map((entry) => idToKey.get(entry.memory.id)).filter(Boolean);
    const rankedGroups = new Set(ranked.slice(0, limit).map(groupOf));
    const expectedGroups = new Set(query.expected.map(groupOf));
    rows.push({
      query: query.text,
      ranked,
      groupRecallAt5: [...expectedGroups].some((group) => rankedGroups.has(group)) ? 1 : 0,
      twinRecallAt5: query.expected.filter((key) => ranked.includes(key)).length / query.expected.length,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    corpus: { memories: corpus.memories.length, queries: corpus.queries.length },
    active: Number(active.n),
    merged,
    duplicateQueries: rows.length,
    groupRecallAt5: round(rows.reduce((sum, row) => sum + row.groupRecallAt5, 0) / Math.max(rows.length, 1)),
    twinRecallAt5: round(rows.reduce((sum, row) => sum + row.twinRecallAt5, 0) / Math.max(rows.length, 1)),
    rows,
  };
}

export function formatSummary(report) {
  return [
    `seeded ${report.corpus.memories} memories, ${report.active} active after write-time dedupe (${report.merged} merged)`,
    `duplicate queries: ${report.duplicateQueries}`,
    `group recall@5: ${report.groupRecallAt5}`,
    `twin recall@5: ${report.twinRecallAt5} (a merged pair can return at most one copy)`,
  ].join('\n');
}

async function main() {
  const db = await openDatabase(':memory:');
  try {
    const report = await runDedupeBench({ db });
    if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else process.stdout.write(`${formatSummary(report)}\n`);
    if (process.argv.includes('--write')) {
      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(RESULTS_DIR, 'dedupe.json'), `${JSON.stringify(report, null, 2)}\n`);
    }
  } finally {
    await db.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
