import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories, recordOutcome } = await import('../../lib/store.mjs');
const { graphSupport } = await import('../../lib/graph.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';
const otherProject = 'dddddddddddd';

async function add(body, title, extra = {}) {
  return (await addMemory(db, { body, title, scope: 'project', projectId, ...extra })).memory;
}

test('graph support is empty without probes', async () => {
  assert.equal((await graphSupport(db, { ids: [], projectId })).size, 0);
});

test('counts confirmed neighbours in both directions', async () => {
  const anchor = await add('Anchor rule.', 'Anchor', { importance: 0.9, pinned: true });
  const outgoing = await add('Outgoing fact.', 'Outgoing');
  const incoming = await add('Incoming fact.', 'Incoming');
  await linkMemories(db, outgoing.id, anchor.id, 'derived_from');
  await linkMemories(db, anchor.id, incoming.id, 'relates_to');

  const support = await graphSupport(db, { ids: [outgoing.id, incoming.id], projectId });
  assert.ok(support.get(outgoing.id) > 0);
  assert.ok(support.get(incoming.id) > 0);
});

test('success, pinning and protection all confirm a neighbour', async () => {
  const learned = await add('Learned fact.', 'Learned', { importance: 0.5 });
  await recordOutcome(db, learned.id, { outcome: 'success' });
  const probe = await add('Probe fact.', 'Probe');
  await linkMemories(db, probe.id, learned.id, 'relates_to');

  const support = await graphSupport(db, { ids: [probe.id], projectId });
  assert.ok(support.get(probe.id) >= 1 / 3);
});

test('unconfirmed neighbours and contradicts add no support', async () => {
  const probe = await add('Probe fact.', 'Probe2');
  const plain = await add('Plain fact.', 'Plain');
  const opposite = await add('Never use that.', 'Opposite');
  await linkMemories(db, probe.id, plain.id, 'relates_to');
  await linkMemories(db, probe.id, opposite.id, 'contradicts');

  const support = await graphSupport(db, { ids: [probe.id], projectId });
  assert.equal(support.get(probe.id), undefined);
});

test('respects project scope', async () => {
  const foreign = (await addMemory(db, {
    body: 'Foreign anchor.',
    title: 'Foreign',
    scope: 'project',
    projectId: otherProject,
    importance: 0.9,
    pinned: true,
  })).memory;
  const probe = await add('Local probe.', 'Local');
  await linkMemories(db, probe.id, foreign.id, 'relates_to');

  const support = await graphSupport(db, { ids: [probe.id], projectId });
  assert.equal(support.get(probe.id), undefined);
});

test('support saturates at three confirmed neighbours', async () => {
  const probe = await add('Saturation probe.', 'Saturation');
  for (let index = 0; index < 3; index += 1) {
    const anchor = await add(`Anchor ${index}.`, `Anchor ${index}`, { importance: 0.9, pinned: true });
    await linkMemories(db, probe.id, anchor.id, 'relates_to');
  }

  const support = await graphSupport(db, { ids: [probe.id], projectId });
  assert.equal(support.get(probe.id), 1);
});

test.after(async () => db.close());
