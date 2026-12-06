import test from 'node:test';
import assert from 'node:assert/strict';

import { openDatabase } from '../../lib/db.mjs';
import { addMemory } from '../../lib/store.mjs';

test('re-adding the same memory with higher importance promotes it', async () => {
  const db = await openDatabase(':memory:');
  const first = await addMemory(db, {
    projectId: 'p1',
    title: 'Пакетный менеджер',
    body: 'Проект использует pnpm, а не npm',
    importance: 0.5,
  });
  const second = await addMemory(db, {
    projectId: 'p1',
    title: 'Пакетный менеджер',
    body: 'Проект использует pnpm, а не npm',
    importance: 0.95,
  });

  assert.equal(second.deduplicated, true);
  assert.equal(second.memory.id, first.memory.id);
  assert.equal(second.memory.importance, 0.95, 'the higher importance must survive the merge');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM memories').get()).n, 1);
});

test('re-adding with a lower importance does not demote the memory', async () => {
  const db = await openDatabase(':memory:');
  await addMemory(db, { projectId: 'p2', title: 't', body: 'важное правило проекта', importance: 0.9 });
  const second = await addMemory(db, { projectId: 'p2', title: 't', body: 'важное правило проекта', importance: 0.2 });
  assert.equal(second.memory.importance, 0.9);
});
