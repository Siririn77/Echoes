// Free retrieval diagnostics: no answer model, no judge, no tokens spent.
//
// For each question, asks the memory layer for k sessions and reports whether the
// gold evidence is fully covered (every answer session found), partially covered,
// or missed. Multi-session questions need *all* of their gold sessions, so a high
// recall@5 can still mean the reader never sees a complete picture.
//
//   node bench/longmemeval/coverage.mjs --data /root/lme/lme_s.json --home <db> \
//        --types multi-session --k 5,10,20,50

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const dataPath = arg('data', '/root/lme/lme_s.json');
const home = arg('home', '');
const types = (arg('types', '') || '').split(',').map((value) => value.trim()).filter(Boolean);
const ks = (arg('k', '5,10,20,50')).split(',').map(Number);
const limit = Number(arg('limit', '0'));

if (!home) throw new Error('--home is required');
process.env.ECHOES_HOME = home;

const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
const { searchMemories } = await import(path.join(ROOT, 'lib/search.mjs'));

let data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
if (types.length) data = data.filter((instance) => types.includes(instance.question_type));
if (limit) data = data.slice(0, limit);

const db = await openDatabase(path.join(home, 'lme.db'));
const maxK = Math.max(...ks);
const stats = Object.fromEntries(ks.map((k) => [k, { full: 0, partial: 0, none: 0 }]));

for (const instance of data) {
  const hits = await searchMemories(db, {
    query: instance.question,
    projectId: instance.question_id,
    limit: maxK,
    graphBoost: true,
  });
  const found = hits.map((hit) => String(hit.memory.title).split(' ').pop());
  const gold = instance.answer_session_ids;
  for (const k of ks) {
    const top = new Set(found.slice(0, k));
    const hitsGold = gold.filter((id) => top.has(id)).length;
    const bucket = stats[k];
    if (hitsGold === gold.length) bucket.full += 1;
    else if (hitsGold > 0) bucket.partial += 1;
    else bucket.none += 1;
  }
}

console.log(`\ncoverage, ${data.length} questions, types=${types.join(',') || 'all'}`);
console.log('| k | full | partial | none |');
console.log('| --- | --- | --- | --- |');
for (const k of ks) {
  const { full, partial, none } = stats[k];
  console.log(`| ${k} | ${(100 * full / data.length).toFixed(1)}% | ${(100 * partial / data.length).toFixed(1)}% | ${(100 * none / data.length).toFixed(1)}% |`);
}
await db.close();
