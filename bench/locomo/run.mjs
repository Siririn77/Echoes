#!/usr/bin/env node
// LoCoMo (Maharana et al., 2024) — session-level retrieval.
//
// Dataset: snap-research/locomo, data/locomo10.json. Ten long multi-session
// conversations; each question carries `evidence` dia_ids. The unit of retrieval
// is the session that holds them.
//
// Two arms over identical documents:
//   fts5   — BM25 over the OR of the query terms
//   echoes — searchMemories on the same sessions
//
//   node bench/locomo/run.mjs --data /root/locomo/locomo10.json

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const dataPath = arg('data', '/root/locomo/locomo10.json');
const outPath = arg('out', path.join(HERE, 'results-locomo.json'));
const embedModel = arg('embed-model', 'baai/bge-m3');
const useEmbeddings = process.argv.includes('--embed') || Boolean(process.env.ECHOES_BENCH_EMBED);
const minSimilarity = Number(arg('min-sim', '0.2'));
const questionLimit = Number(arg('limit', '0'));
const reuseHome = arg('home', '');
const split = arg('split', 'all');

const home = reuseHome || fs.mkdtempSync(path.join(os.tmpdir(), 'locomo-home-'));
process.env.ECHOES_HOME = home;
if (useEmbeddings) {
  const base = (process.env.ECHOES_EMBED_BASE || '').trim();
  const key = (process.env.ECHOES_EMBED_KEY || '').trim();
  if (!base || !key) throw new Error('set ECHOES_EMBED_BASE and ECHOES_EMBED_KEY for --embed');
  process.env.ECHOES_EMBED_KEY = key;
  process.env.ECHOES_CHUNK_MAX_CHARS = '100000';
  fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(home, 'memory', 'config.json'), JSON.stringify({
    embeddings: {
      enabled: true,
      provider: 'openai',
      url: base,
      model: embedModel,
      apiKeyEnv: 'ECHOES_EMBED_KEY',
      timeoutMs: 60000,
      minSimilarity,
      scanLimit: 5000,
    },
  }, null, 2));
}
const { bucketOf, guardOutputPath } = await import(path.join(ROOT, 'bench/split.mjs'));
guardOutputPath(outPath, split);
const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
const { importMemory } = await import(path.join(ROOT, 'lib/store.mjs'));
const { searchMemories } = await import(path.join(ROOT, 'lib/search.mjs'));

const samples = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

const file = path.join(home, 'locomo.db');
const db = await openDatabase(file);
const fts = new DatabaseSync(file);
fts.exec('CREATE VIRTUAL TABLE IF NOT EXISTS bm25_docs USING fts5(doc_id UNINDEXED, project UNINDEXED, text)');
const insertBm25 = fts.prepare('INSERT INTO bm25_docs(doc_id, project, text) VALUES (?, ?, ?)');

// session -> text, and dia_id -> session, per conversation
const sessionOf = new Map();

for (const sample of samples) {
  const project = sample.sample_id;
  const conversation = sample.conversation;
  for (const key of Object.keys(conversation)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = conversation[key];
    if (!Array.isArray(turns)) continue;
    for (const turn of turns) sessionOf.set(`${project}|${turn.dia_id}`, `${project}|${key}`);
    if (reuseHome) continue;
    const text = turns.map((turn) => `${turn.speaker} (${turn.dia_id}): ${turn.text}`).join('\n');
    const date = conversation[`${key}_date_time`] || '';
    await importMemory(db, {
      allowLong: true,
      projectId: project,
      scope: 'project',
      title: `${project} ${key} ${date}`.trim(),
      body: text,
      importance: 0.5,
    });
    insertBm25.run(`${project}|${key}`, project, text);
  }
}

function bm25Query(text) {
  const terms = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const unique = [...new Set(terms.filter((term) => term.length > 2))].slice(0, 64);
  return unique.length ? unique.map((term) => `"${term}"`).join(' OR ') : null;
}

const bm25 = fts.prepare('SELECT doc_id FROM bm25_docs WHERE project = ? AND bm25_docs MATCH ? ORDER BY bm25(bm25_docs) LIMIT 20');

const ndcgAt = (ranked, relevant, k) => {
  let dcg = 0;
  for (let i = 0; i < Math.min(k, ranked.length); i += 1) if (relevant.has(ranked[i])) dcg += 1 / Math.log2(i + 2);
  let idcg = 0;
  for (let i = 0; i < Math.min(k, relevant.size); i += 1) idcg += 1 / Math.log2(i + 2);
  return idcg ? dcg / idcg : 0;
};
const recallAt = (ranked, relevant, k) => {
  let hit = 0;
  for (const id of ranked.slice(0, k)) if (relevant.has(id)) hit += 1;
  return relevant.size ? hit / relevant.size : 0;
};

const rows = [];
for (const sample of samples) {
  const project = sample.sample_id;
  for (const qa of questionLimit ? sample.qa.slice(0, Math.ceil(questionLimit / samples.length)) : sample.qa) {
    if (split !== 'all' && bucketOf(qa.question) !== split) continue;
    const relevant = new Set((qa.evidence || []).map((dia) => sessionOf.get(`${project}|${dia}`)).filter(Boolean));
    if (!relevant.size) continue;

    let ftsRanked = [];
    const match = bm25Query(qa.question);
    if (match) {
      try {
        ftsRanked = bm25.all(project, match).map((row) => row.doc_id);
      } catch { ftsRanked = []; }
    }

    const hits = await searchMemories(db, { query: qa.question, projectId: project, limit: 20, graphBoost: true });
    const echoesRanked = hits.map((hit) => `${project}|${String(hit.memory.title).split(' ')[1]}`);

    rows.push({
      category: String(qa.category),
      adversarial: Number(qa.category) === 5,
      fts: { r5: recallAt(ftsRanked, relevant, 5), r10: recallAt(ftsRanked, relevant, 10), ndcg5: ndcgAt(ftsRanked, relevant, 5) },
      echoes: { r5: recallAt(echoesRanked, relevant, 5), r10: recallAt(echoesRanked, relevant, 10), ndcg5: ndcgAt(echoesRanked, relevant, 5) },
      echoesReturned: hits.length,
    });
  }
}

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const summary = (system) => ({
  r5: mean(rows.map((row) => row[system].r5)),
  r10: mean(rows.map((row) => row[system].r10)),
  ndcg5: mean(rows.map((row) => row[system].ndcg5)),
});

const byCategory = {};
for (const category of [...new Set(rows.map((row) => row.category))].sort()) {
  const subset = rows.filter((row) => row.category === category);
  byCategory[category] = {
    n: subset.length,
    fts: { r5: mean(subset.map((row) => row.fts.r5)), ndcg5: mean(subset.map((row) => row.fts.ndcg5)) },
    echoes: { r5: mean(subset.map((row) => row.echoes.r5)), ndcg5: mean(subset.map((row) => row.echoes.ndcg5)) },
  };
}

const result = {
  dataset: 'snap-research/locomo:data/locomo10.json',
  questions: rows.length,
  sessions: sessionOf.size,
  embedder: 'disabled (lexical only)',
  overall: { fts: summary('fts'), echoes: summary('echoes') },
  byCategory,
  rows,
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');

console.log(`\nLoCoMo retrieval, ${rows.length} questions`);
console.log('| System | R@5 | R@10 | NDCG@5 |');
console.log('| --- | --- | --- | --- |');
for (const system of ['fts', 'echoes']) {
  const value = result.overall[system];
  console.log(`| ${system} | ${value.r5.toFixed(3)} | ${value.r10.toFixed(3)} | ${value.ndcg5.toFixed(3)} |`);
}
console.log('\nby category:');
for (const [category, value] of Object.entries(byCategory)) {
  console.log(`  cat ${category} n=${String(value.n).padStart(3)}  fts ${value.fts.r5.toFixed(3)}  echoes ${value.echoes.r5.toFixed(3)}`);
}
await db.close();
if (!reuseHome) fs.rmSync(home, { recursive: true, force: true });
