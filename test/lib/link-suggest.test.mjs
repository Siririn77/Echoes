import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories } = await import('../../lib/store.mjs');
const { suggestLinksFromEntities, writeSuggestions } = await import('../../lib/link-suggest.mjs');
const { listEdges, edgeCoverage } = await import('../../lib/links.mjs');
const { runMaintenance } = await import('../../lib/maintenance.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');

const db = await openDatabase();
const projectId = 'suggest001';

async function seed(body, entities) {
  const { memory } = await addMemory(db, {
    body,
    kind: 'fact',
    scope: 'project',
    projectId,
    tags: (entities || []).map((name) => `entity:${name}`),
  });
  return memory;
}

test('memories sharing an entity become proposals, not edges', async () => {
  const left = await seed('Marina leads the payments migration.', ['Marina']);
  const right = await seed('Marina reviews the rollout plan on Friday.', ['Marina']);

  const suggestions = await suggestLinksFromEntities(db, { projectId });
  assert.equal(suggestions.entities, 1);
  assert.ok(suggestions.written.some((edge) => edge.src === left.id && edge.dst === right.id));

  const before = await edgeCoverage(db, { projectId });
  await writeSuggestions(db, suggestions);

  const proposals = await listEdges(db, { origin: 'proposed', limit: 50 });
  assert.ok(proposals.some((edge) => edge.note.includes('shared entity: Marina')));

  const after = await edgeCoverage(db, { projectId });
  assert.equal(after.covered, before.covered, 'a proposal must not change coverage');
});

test('an entity that appears almost everywhere is skipped as noise', async () => {
  for (let index = 0; index < 14; index += 1) {
    await seed(`Routine note ${index} about the weekly sync.`, ['weekly-sync']);
  }
  const suggestions = await suggestLinksFromEntities(db, { projectId, maxGroupSize: 12 });
  assert.ok(suggestions.skipped >= 1, 'the oversize group must be reported as skipped');
  assert.ok(!suggestions.written.some((edge) => edge.note.includes('weekly-sync')));
});

test('an existing edge is never proposed twice', async () => {
  const left = await seed('Podman replaces Docker for the staging host.', ['podman']);
  const right = await seed('The staging host runs Podman since March.', ['podman']);
  await linkMemories(db, left.id, right.id, 'relates_to', { why: 'both describe the staging container runtime' });

  const suggestions = await suggestLinksFromEntities(db, { projectId });
  assert.ok(!suggestions.written.some(
    (edge) => (edge.src === left.id && edge.dst === right.id) || (edge.src === right.id && edge.dst === left.id),
  ));
});

test('the per-entity cap bounds a large but legal group', async () => {
  const members = [];
  for (let index = 0; index < 6; index += 1) {
    members.push(await seed(`Billing incident ${index} on the checkout service.`, ['checkout-service']));
  }
  const suggestions = await suggestLinksFromEntities(db, { projectId, maxPerEntity: 3 });
  const fromThisEntity = suggestions.written.filter((edge) => edge.note.includes('checkout-service'));
  assert.ok(fromThisEntity.length <= 3, `expected at most 3, got ${fromThisEntity.length}`);
});

test('the nightly suggestion pass runs once a day, not on every session end', async () => {
  await seed('Deploy notes for the suggestion pass.', ['suggest-pass']);
  await seed('More deploy notes for the same entity.', ['suggest-pass']);

  const now = Date.now();
  const first = await runMaintenance(db, { config: DEFAULT_CONFIG, now, full: true });
  assert.ok(first.suggestions, 'the first full run proposes');

  const second = await runMaintenance(db, { config: DEFAULT_CONFIG, now: now + 60000, full: true });
  assert.equal(second.suggestions, null, 'a second run inside the window does nothing');
});

test('pronouns and role nouns never become entities', async () => {
  const { isUsableEntity } = await import('../../lib/facts.mjs');
  for (const bad of ['I', 'user', 'employees', 'я', 'люди', 'ab', '2026']) {
    assert.equal(isUsableEntity(bad), false, `${bad} must be rejected`);
  }
  for (const good of ['Marina', 'Podman', 'payments service', 'Japan']) {
    assert.equal(isUsableEntity(good), true, `${good} must be accepted`);
  }
});
