import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const {
  saveHandoff,
  readHandoff,
  clearHandoff,
  composeHandoff,
} = await import('../../lib/handoff.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

after(async () => db.close());

test('composes fields into a compact handoff with newlines', () => {
  assert.equal(
    composeHandoff({ goal: 'Ship handoff', done: 'Schema', next: 'Tests', blockers: 'None' }),
    'Goal: Ship handoff\nDone: Schema\nNext: Tests\nBlockers: None',
  );
  assert.equal(composeHandoff({ body: 'Line one\nLine two' }), 'Line one\nLine two');
});

test('saves and reads a project handoff', async () => {
  const saved = await saveHandoff(db, {
    projectId,
    body: 'Goal: ship handoff.\nNext: run tests.',
    ttlDays: 7,
  });
  assert.match(saved.memory.id, /^M:/);
  assert.equal(saved.memory.key, 'session.handoff');
  assert.equal(saved.memory.scope, `project:${projectId}`);

  const read = await readHandoff(db, { projectId });
  assert.equal(read.memory.id, saved.memory.id);
  assert.equal(read.memory.body, 'Goal: ship handoff.\nNext: run tests.');
  assert.equal(read.stale, false);
});

test('saving again updates the same slot', async () => {
  const before = await readHandoff(db, { projectId });
  const saved = await saveHandoff(db, { projectId, body: 'Goal: updated.' });
  assert.equal(saved.memory.id, before.memory.id);
  assert.equal((await readHandoff(db, { projectId })).memory.body, 'Goal: updated.');
});

test('an expired handoff is not returned', async () => {
  await saveHandoff(db, { projectId, body: 'Goal: expired.', ttlDays: 1 });
  const row = await db.prepare("SELECT id FROM memories WHERE slot_key = 'session.handoff' AND status = 'active'").get();
  await db.prepare("UPDATE memories SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
  assert.equal(await readHandoff(db, { projectId }), null);
});

test('staleness is based on updated_at', async () => {
  await saveHandoff(db, { projectId, body: 'Goal: stale.' });
  const row = await db.prepare("SELECT id FROM memories WHERE slot_key = 'session.handoff' AND status = 'active'").get();
  await db.prepare("UPDATE memories SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
  assert.equal((await readHandoff(db, { projectId, staleDays: 3 })).stale, true);
});

test('clear soft-deletes the slot', async () => {
  const before = await readHandoff(db, { projectId });
  const cleared = await clearHandoff(db, { projectId });
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.id, before.memory.id);
  assert.equal(await readHandoff(db, { projectId }), null);
});

test('different projects do not share handoffs', async () => {
  await saveHandoff(db, { projectId: '111122223333', body: 'Other project.' });
  assert.equal(await readHandoff(db, { projectId: 'aaaabbbbcccc' }), null);
});
