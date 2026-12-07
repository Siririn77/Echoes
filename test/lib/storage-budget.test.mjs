import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, updateMemory } = await import('../../lib/store.mjs');
const { memoryHistory } = await import('../../lib/history.mjs');
const { compactEventHistory } = await import('../../lib/maintenance.mjs');
const { TRIGRAM_BODY_LIMIT } = await import('../../lib/db/schema.mjs');

const db = await openDatabase();

test('a body beyond the limit is refused with the limit named', async () => {
  await assert.rejects(
    () => addMemory(db, { body: 'x'.repeat(30000), scope: 'global' }),
    /memory body is 30000 chars, limit is 20000/,
  );
});

test('the same body is accepted when the caller says it is a document', async () => {
  const { memory } = await addMemory(db, { body: 'y'.repeat(25000), scope: 'global', allowLong: true });
  assert.equal(memory.body.length, 25000);
});

test('the journal keeps a body hash, never a copy', async () => {
  const { memory } = await addMemory(db, { body: 'Deployments go through the staging host.', scope: 'global' });
  const events = await memoryHistory(db, { id: memory.id });
  const add = events.find((event) => event.action === 'add');
  assert.ok(add.after.bodySha, 'the event must carry a hash');
  assert.equal(add.after.body, undefined, 'the event must not carry the body');
});

test('compaction rewrites old events that still hold the body', async () => {
  const { memory } = await addMemory(db, { body: 'Legacy event body.', scope: 'global' });
  await db.prepare('UPDATE events SET after_json = ? WHERE memory_id = ?')
    .run(JSON.stringify({ id: memory.id, body: 'Legacy event body.' }), memory.id);

  const rewritten = await compactEventHistory(db, { limit: 50 });
  assert.ok(rewritten >= 1);

  const row = await db.prepare('SELECT after_json FROM events WHERE memory_id = ? ORDER BY seq DESC LIMIT 1').get(memory.id);
  const payload = JSON.parse(row.after_json);
  assert.equal(payload.body, undefined);
  assert.equal(payload.bodyLen, 'Legacy event body.'.length);
});

// Контентлесс-индекс не отдаёт колонки назад, поэтому проверяем совпадением:
// триграмма ищет только то, что в индекс положили.
async function trigramHits(needle) {
  const rows = await db.prepare('SELECT rowid FROM memories_fts_tri WHERE memories_fts_tri MATCH ?').all(needle);
  const ids = [];
  for (const row of rows) {
    const memory = await db.prepare('SELECT id FROM memories WHERE rowid = ?').get(row.rowid);
    if (memory) ids.push(memory.id);
  }
  return ids;
}

test('a long body stays out of the trigram index', async () => {
  const short = await addMemory(db, { body: 'PNPM lockfile at repo root.', title: 'Tools', scope: 'global' });
  const long = await addMemory(db, { body: `zzz${'q'.repeat(TRIGRAM_BODY_LIMIT)}zzz`, title: 'Long note', scope: 'global' });

  assert.ok((await trigramHits('lockfile')).includes(short.memory.id));
  assert.ok(!(await trigramHits('qqqqqq')).includes(long.memory.id), 'a long body must not be indexed by trigram');
});

test('an update keeps the index in step', async () => {
  const { memory } = await addMemory(db, { body: 'Version one of the note.', title: 'Note', scope: 'global' });
  await updateMemory(db, memory.id, { body: 'Version two of the note.' });
  assert.ok((await trigramHits('two of the note')).includes(memory.id));
  assert.ok(!(await trigramHits('one of the note')).includes(memory.id));
});
