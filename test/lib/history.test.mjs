import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, updateMemory } = await import('../../lib/store.mjs');
const { memoryHistory } = await import('../../lib/history.mjs');

test('history returns field-level changes for updates', async () => {
  const db = await openDatabase(':memory:');
  try {
    const memory = (await addMemory(db, {
      body: 'Old body.',
      title: 'Old title',
      scope: 'global',
      importance: 0.6,
    })).memory;

    await updateMemory(db, memory.id, {
      body: 'New body.',
      title: 'New title',
      importance: 0.8,
    });

    const events = await memoryHistory(db, { id: memory.id });
    const update = events.find((event) => event.action === 'update');
    assert.ok(update);
    assert.ok(update.changes.some((change) => (
      change.field === 'title' && change.before === 'Old title' && change.after === 'New title'
    )));
    // Тело в журнал не копируется: его отслеживают длина и хеш, иначе каждая
    // запись лежит в базе дважды.
    assert.ok(update.changes.some((change) => (
      change.field === 'bodySha' || change.field === 'bodyLen'
    )), 'a body edit must be visible as a hash or length change');

    const recent = await memoryHistory(db, { limit: 5 });
    assert.ok(recent.some((event) => event.memoryId === memory.id));
  } finally {
    await db.close();
  }
});
