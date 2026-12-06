import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories } = await import('../../lib/store.mjs');
const { findConflictPairs, findConflictLinks, conflictReport } = await import('../../lib/conflicts.mjs');

const projectId = 'aaaabbbbcccc';

async function add(db, body, title, extra = {}) {
  return (await addMemory(db, {
    body,
    title,
    scope: 'project',
    projectId,
    importance: 0.8,
    ...extra,
  })).memory;
}

test('finds opposite-polarity pairs with high similarity', async () => {
  const db = await openDatabase(':memory:');
  try {
    const positive = await add(db, 'Use pnpm for package management.', 'Use pnpm');
    const negative = await add(db, 'Never use pnpm for package management.', 'Do not use pnpm');
    const pairs = await findConflictPairs(db, { projectId, threshold: 0.4 });

    assert.ok(pairs.some((pair) => (
      (pair.a.id === positive.id && pair.b.id === negative.id)
      || (pair.a.id === negative.id && pair.b.id === positive.id)
    )));
  } finally {
    await db.close();
  }
});

test('same-polarity memories are not conflicts', async () => {
  const db = await openDatabase(':memory:');
  try {
    await add(db, 'Use pnpm for package management.', 'Use pnpm');
    await add(db, 'Use pnpm for all package installs.', 'Use pnpm everywhere');
    const pairs = await findConflictPairs(db, { projectId, threshold: 0.4 });
    assert.equal(pairs.length, 0);
  } finally {
    await db.close();
  }
});

test('explicit contradicts links are reported and filter possible pairs', async () => {
  const db = await openDatabase(':memory:');
  try {
    const positive = await add(db, 'Use pnpm for package management.', 'Use pnpm');
    const negative = await add(db, 'Never use pnpm for package management.', 'Do not use pnpm');
    await linkMemories(db, negative.id, positive.id, 'contradicts');

    const links = await findConflictLinks(db, {});
    assert.equal(links.length, 1);
    assert.equal(links[0].src, negative.id);
    assert.equal(links[0].dst, positive.id);

    const report = await conflictReport(db, { projectId, threshold: 0.4 });
    assert.equal(report.counts.explicit, 1);
    assert.equal(report.counts.possible, 0);
  } finally {
    await db.close();
  }
});

test('unrelated memories do not produce pairs', async () => {
  const db = await openDatabase(':memory:');
  try {
    await add(db, 'The sky is blue.', 'Sky');
    await add(db, 'Never use pnpm for package management.', 'Do not use pnpm');
    const pairs = await findConflictPairs(db, { projectId, threshold: 0.55 });
    assert.equal(pairs.length, 0);
  } finally {
    await db.close();
  }
});
