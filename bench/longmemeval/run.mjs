#!/usr/bin/env node
// LongMemEval (Wu et al., 2025) — retrieval track, run locally.
//
// Dataset: xiaowu0162/longmemeval-cleaned, longmemeval_s_cleaned.json (500 questions,
// ~53 sessions each). The task: given a question, rank the session that holds the
// evidence. Scored against `answer_session_ids`, no LLM judge involved.
//
// Two arms over the same sessions:
//   fts5   — plain SQLite FTS5/BM25, the floor any memory layer starts from
//   echoes — Echoes `searchMemories` on the same documents
//
//   node bench/longmemeval/run.mjs --data /root/lme/lme_s.json [--limit 500]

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

const dataPath = arg('data', '/root/lme/lme_s.json');
const limit = Number(arg('limit', 500));
const outPath = arg('out', path.join(HERE, 'results.json'));
const embedModel = arg('embed-model', 'baai/bge-m3');
const useEmbeddings = process.argv.includes('--embed') || Boolean(process.env.ECHOES_BENCH_EMBED);
const minSimilarity = Number(arg('min-sim', '0.2'));
const reuseHome = arg('home', '');
const keepHome = process.argv.includes('--keep');
const split = arg('split', 'all');
const onlyIds = (arg('ids', '') || '').split(',').map((value) => value.trim()).filter(Boolean);
const handEdgesPath = arg('hand-edges', '');

const home = reuseHome || fs.mkdtempSync(path.join(os.tmpdir(), 'lme-home-'));
process.env.ECHOES_HOME = home;
const graphJson = arg('graph-json', '');
if (graphJson) {
  const configFile = path.join(home, 'memory', 'config.json');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  const current = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  current.fusion = JSON.parse(graphJson);
  fs.writeFileSync(configFile, JSON.stringify(current, null, 2));
}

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
const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
const { importMemory } = await import(path.join(ROOT, 'lib/store.mjs'));
const { searchMemories } = await import(path.join(ROOT, 'lib/search.mjs'));
const { loadConfig } = await import(path.join(ROOT, 'lib/config.mjs'));

const { filterSplit, guardOutputPath } = await import(path.join(ROOT, 'bench/split.mjs'));
guardOutputPath(outPath, split);
const splitRows = filterSplit(JSON.parse(fs.readFileSync(dataPath, 'utf8')), {
  split,
  idOf: (row) => row.question_id,
});
const data = (onlyIds.length > 0 ? splitRows.filter((row) => onlyIds.includes(row.question_id)) : splitRows)
  .slice(0, limit);
console.log(`instances: ${data.length} (split: ${split})`);

const sessionText = (turns) => turns
  .map((turn) => `${turn.role}: ${turn.content}`)
  .join('\n');

const file = path.join(home, 'lme.db');
const db = await openDatabase(file);
const fts = new DatabaseSync(file);
fts.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS bm25_docs USING fts5(doc_id UNINDEXED, project UNINDEXED, text)`);
const insertBm25 = fts.prepare('INSERT INTO bm25_docs(doc_id, project, text) VALUES (?, ?, ?)');

const started = Date.now();
for (const [index, instance] of (reuseHome ? [] : data).entries()) {
  const sessions = instance.haystack_sessions;
  const ids = instance.haystack_session_ids;
  const dates = instance.haystack_dates;
  for (let s = 0; s < sessions.length; s += 1) {
    const body = sessionText(sessions[s]);
    if (!body.trim()) continue;
    await importMemory(db, {
      allowLong: true,
      projectId: instance.question_id,
      scope: 'project',
      title: `session ${dates[s] || ''} ${ids[s]}`,
      body,
      importance: 0.5,
    });
    insertBm25.run(ids[s], instance.question_id, body);
  }
  if ((index + 1) % 50 === 0) console.log(`ingested ${index + 1}/${data.length} in ${Math.round((Date.now() - started) / 1000)} s`);
}

if (useEmbeddings) {
  const { embedAll } = await import(path.join(ROOT, 'bench/lib/embed-pool.mjs'));
  await embedAll(db, { concurrency: 3 });
}

if (process.argv.includes('--entity-links')) {
  const { linkRows } = await import(path.join(ROOT, 'bench/lib/link-tokens.mjs'));
  const { proposeEdge } = await import(path.join(ROOT, 'lib/links.mjs'));
  const all = await db.prepare('SELECT id, project_id, title, body FROM memories').all();
  const projects = new Map();
  for (const row of all) {
    if (!projects.has(row.project_id)) projects.set(row.project_id, []);
    projects.get(row.project_id).push(row);
  }
  let edges = 0;
  for (const rows of projects.values()) {
    if (rows.length < 3) continue;
    for (const edge of linkRows(rows, {
      topK: Number(arg('link-topk', 3)),
      minShared: Number(arg('link-min-shared', 2)),
    })) {
      await proposeEdge(db, { src: edge.src, dst: edge.dst, note: 'shared rare words (machine guess)', by: 'bench' });
      edges += 1;
    }
  }
  console.log(`entity links: ${edges}`);
}

if (handEdgesPath) {
  const { curateEdge } = await import(path.join(ROOT, 'lib/links.mjs'));
  const map = JSON.parse(fs.readFileSync(handEdgesPath, 'utf8'));
  const stored = await db.prepare('SELECT id, project_id, title FROM memories').all();
  const lookup = new Map(stored.map((row) => [`${row.project_id}|${String(row.title).split(' ').pop()}`, row.id]));
  let edges = 0;
  let missing = 0;
  for (const [questionId, pairs] of Object.entries(map)) {
    for (const [left, right] of pairs) {
      const src = lookup.get(`${questionId}|${left}`);
      const dst = lookup.get(`${questionId}|${right}`);
      if (!src || !dst) {
        missing += 1;
        continue;
      }
      await curateEdge(db, { src, dst, note: 'hand-built from reading every session in the instance' });
      edges += 1;
    }
  }
  console.log(`hand links: ${edges} (missing ${missing})`);
}

function ndcgAt(ranked, relevant, k) {
  let dcg = 0;
  for (let i = 0; i < Math.min(k, ranked.length); i += 1) {
    if (relevant.has(ranked[i])) dcg += 1 / Math.log2(i + 2);
  }
  let idcg = 0;
  for (let i = 0; i < Math.min(k, relevant.size); i += 1) idcg += 1 / Math.log2(i + 2);
  return idcg ? dcg / idcg : 0;
}

const recallAt = (ranked, relevant, k) => {
  let hit = 0;
  for (const id of ranked.slice(0, k)) if (relevant.has(id)) hit += 1;
  return hit / relevant.size;
};

const bm25 = fts.prepare(`SELECT doc_id FROM bm25_docs WHERE project = ? AND bm25_docs MATCH ? ORDER BY bm25(bm25_docs) LIMIT 20`);

// FTS5 treats a bare question as an implicit AND, which almost never matches a
// natural-language question. The baseline every retriever is measured against is
// BM25 over the OR of the query terms, so the query is built that way.
function bm25Query(text) {
  const terms = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const unique = [...new Set(terms.filter((term) => term.length > 2))].slice(0, 64);
  if (!unique.length) return null;
  return unique.map((term) => `"${term}"`).join(' OR ');
}

const rows = [];
for (const [index, instance] of data.entries()) {
  const relevant = new Set(instance.answer_session_ids);
  const question = instance.question;

  let ftsRanked = [];
  const match = bm25Query(question);
  if (match) {
    try {
      ftsRanked = bm25.all(instance.question_id, match).map((row) => row.doc_id);
    } catch (error) {
      console.error('bm25 failed', instance.question_id, error.message);
      ftsRanked = [];
    }
  }

  const hits = await searchMemories(db, {
    query: question,
    projectId: instance.question_id,
    limit: 20,
    graphBoost: true,
    graphSearch: true,
  });
  const echoesRanked = hits.map((hit) => String(hit.memory.title).split(' ').pop());

  // Та же выдача без графовой руки: пара считается на одном ингесте,
  // иначе разница между прогонами смешалась бы с разницей в импорте.
  const plainHits = await searchMemories(db, {
    query: question,
    projectId: instance.question_id,
    limit: 20,
    graphBoost: false,
    graphSearch: false,
  });
  const plainRanked = plainHits.map((hit) => String(hit.memory.title).split(' ').pop());

  rows.push({
    id: instance.question_id,
    type: instance.question_type,
    fts: { r5: recallAt(ftsRanked, relevant, 5), r10: recallAt(ftsRanked, relevant, 10), ndcg5: ndcgAt(ftsRanked, relevant, 5) },
    echoes: { r5: recallAt(echoesRanked, relevant, 5), r10: recallAt(echoesRanked, relevant, 10), ndcg5: ndcgAt(echoesRanked, relevant, 5) },
    plain: { r5: recallAt(plainRanked, relevant, 5), r10: recallAt(plainRanked, relevant, 10), ndcg5: ndcgAt(plainRanked, relevant, 5) },
  });
  if ((index + 1) % 100 === 0) console.log(`queried ${index + 1}/${data.length}`);
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const summary = (system) => ({
  r5: mean(rows.map((row) => row[system].r5)),
  r10: mean(rows.map((row) => row[system].r10)),
  ndcg5: mean(rows.map((row) => row[system].ndcg5)),
});

const byType = {};
for (const type of [...new Set(rows.map((row) => row.type))].sort()) {
  const subset = rows.filter((row) => row.type === type);
  byType[type] = {
    n: subset.length,
    fts: { r5: mean(subset.map((row) => row.fts.r5)), ndcg5: mean(subset.map((row) => row.fts.ndcg5)) },
    echoes: { r5: mean(subset.map((row) => row.echoes.r5)), ndcg5: mean(subset.map((row) => row.echoes.ndcg5)) },
    plain: { r5: mean(subset.map((row) => row.plain.r5)), ndcg5: mean(subset.map((row) => row.plain.ndcg5)) },
  };
}

const result = {
  dataset: 'xiaowu0162/longmemeval-cleaned:longmemeval_s_cleaned.json',
  instances: rows.length,
  sessions: data.reduce((sum, instance) => sum + instance.haystack_sessions.length, 0),
  embedder: 'disabled (lexical only)',
  ingestSeconds: Math.round((Date.now() - started) / 1000),
  overall: { fts: summary('fts'), echoes: summary('echoes'), plain: summary('plain') },
  byType,
  rows,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');

console.log(`\nLongMemEval retrieval, ${rows.length} questions, ${result.sessions} sessions`);
console.log('| System | R@5 | R@10 | NDCG@5 |');
console.log('| --- | --- | --- | --- |');
for (const system of ['fts', 'echoes', 'plain']) {
  const s = result.overall[system];
  console.log(`| ${system} | ${s.r5.toFixed(3)} | ${s.r10.toFixed(3)} | ${s.ndcg5.toFixed(3)} |`);
}
console.log('\nby type:');
for (const [type, value] of Object.entries(byType)) {
  console.log(`  ${type.padEnd(28)} n=${String(value.n).padStart(3)}  fts R@5 ${value.fts.r5.toFixed(3)}  echoes ${value.echoes.r5.toFixed(3)}  plain ${value.plain.r5.toFixed(3)}`);
}
await db.close();
if (!reuseHome && !keepHome) fs.rmSync(home, { recursive: true, force: true });
if (keepHome) console.log(`home: ${home}`);
