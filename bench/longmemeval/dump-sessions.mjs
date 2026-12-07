// Дамп превью сессий одного инстанса: чтобы рёбра можно было построить руками.
// node bench/longmemeval/dump-sessions.mjs --data /root/lme/lme_s.json --id <question_id> --chars 160

import fs from 'node:fs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const dataPath = arg('data', '/root/lme/lme_s.json');
const wanted = arg('id', '');
const chars = Number(arg('chars', 160));
const listMode = process.argv.includes('--list');

const rows = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

if (listMode) {
  const type = arg('type', 'multi-session');
  const split = arg('split', 'dev');
  const { bucketOf } = await import('../split.mjs');
  const picked = rows
    .filter((row) => row.question_type === type && (split === 'all' || bucketOf(row.question_id) === split))
    .slice(0, Number(arg('limit', 8)));
  for (const row of picked) {
    console.log(`${row.question_id}\t${row.haystack_sessions.length} sessions\t${row.question}`);
  }
  process.exit(0);
}

const instance = rows.find((row) => row.question_id === wanted);
if (!instance) throw new Error(`no instance ${wanted}`);

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, chars);
instance.haystack_sessions.forEach((turns, index) => {
  const sessionId = instance.haystack_session_ids[index] ?? turns[0]?.session_id ?? `s${index}`;
  const preview = turns.slice(0, 4).map((turn) => `${turn.role}: ${clean(turn.content)}`).join(' | ');
  console.log(`${index}\t${sessionId}\t${preview}`);
});
