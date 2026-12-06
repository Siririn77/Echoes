import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const {
  addMemory,
  updateMemory,
  deleteMemory,
  getMemories,
  listMemories,
} = await import('../../lib/store.mjs');
const { searchMemories } = await import('../../lib/search.mjs');
const { saveProfile, profileStatus } = await import('../../lib/profile.mjs');
const { saveHandoff, readHandoff } = await import('../../lib/handoff.mjs');
const { saveProjectMap, readProjectMap } = await import('../../lib/project-map.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

const alice = { mode: 'team', user: 'alice', team: 'acme', role: 'member' };
const bob = { mode: 'team', user: 'bob', team: 'acme', role: 'member' };
const root = { mode: 'team', user: 'root', team: 'acme', role: 'admin' };
const eve = { mode: 'team', user: 'eve', team: 'acme', role: 'reader' };

async function add(body, title, identity, extra = {}) {
  return (await addMemory(db, {
    body,
    title,
    scope: 'project',
    projectId,
    identity,
    ...extra,
  })).memory;
}

test('private memories stay with their owner and shared memories reach the team', async () => {
  const privateMemory = await add('Alice keeps the deploy key in the vault.', 'Alice private', alice);
  const shared = await add('The build command is npm test.', 'Shared build', alice, { visibility: 'shared' });

  assert.equal(privateMemory.owner, 'alice');
  assert.equal(privateMemory.visibility, 'private');
  assert.equal(shared.visibility, 'shared');
  assert.equal(shared.teamId, 'acme');

  const bobList = await listMemories(db, { projectId, identity: bob });
  assert.ok(bobList.some((memory) => memory.id === shared.id));
  assert.ok(!bobList.some((memory) => memory.id === privateMemory.id));

  const adminList = await listMemories(db, { projectId, identity: root });
  assert.ok(adminList.some((memory) => memory.id === privateMemory.id));

  const bobGet = await getMemories(db, [privateMemory.id], { identity: bob });
  assert.equal(bobGet.length, 0);
  const aliceGet = await getMemories(db, [privateMemory.id], { identity: alice });
  assert.equal(aliceGet.length, 1);
});

test('search respects visibility', async () => {
  await add('Alice uses a private staging password rotation.', 'Private rotation', alice);
  const foundByBob = await searchMemories(db, {
    query: 'private staging password rotation',
    projectId,
    identity: bob,
  });
  assert.equal(foundByBob.length, 0);
  const foundByAlice = await searchMemories(db, {
    query: 'private staging password rotation',
    projectId,
    identity: alice,
  });
  assert.ok(foundByAlice.length > 0);
});

test('members edit shared entries but only owners and admins remove them', async () => {
  const shared = await add('Shared release checklist lives here.', 'Shared checklist', alice, { visibility: 'shared' });

  const edited = await updateMemory(db, shared.id, { title: 'Shared checklist v2' }, { identity: bob });
  assert.equal(edited.memory.title, 'Shared checklist v2');

  await assert.rejects(
    () => deleteMemory(db, shared.id, { identity: bob }),
    /permission denied/,
  );

  const removed = await deleteMemory(db, shared.id, { identity: root });
  assert.equal(removed.deleted, true);
});

test('readers cannot write', async () => {
  await assert.rejects(
    () => addMemory(db, { body: 'Reader attempt.', scope: 'global', identity: eve }),
    /reader role/,
  );
});

test('profiles are per user', async () => {
  await saveProfile(db, { user: 'Alice is a backend engineer.' }, { identity: alice });
  const aliceProfile = await profileStatus(db, { identity: alice });
  const bobProfile = await profileStatus(db, { identity: bob });
  assert.equal(aliceProfile.sections.find((section) => section.slot === 'profile.user').body, 'Alice is a backend engineer.');
  assert.equal(bobProfile.sections.find((section) => section.slot === 'profile.user').body, null);
});

test('handoffs are per user', async () => {
  const saved = await saveHandoff(db, { projectId, body: 'Goal: alice handoff.', identity: alice });
  assert.equal(saved.memory.key, 'session.handoff.alice');
  const aliceHandoff = await readHandoff(db, { projectId, identity: alice });
  assert.ok(aliceHandoff);
  const bobHandoff = await readHandoff(db, { projectId, identity: bob });
  assert.equal(bobHandoff, null);
});

test('project maps are shared across the team', async () => {
  const saved = await saveProjectMap(db, {
    projectId,
    body: '# Project map\nlib/ — core',
    identity: alice,
  });
  assert.equal(saved.memory.visibility, 'shared');
  assert.equal(saved.memory.owner, 'alice');

  const bobMap = await readProjectMap(db, { projectId, identity: bob });
  assert.ok(bobMap);
  assert.match(bobMap.memory.body, /lib\/ — core/);

  const bobSave = await saveProjectMap(db, {
    projectId,
    body: '# Project map\nlib/ — core\n## Commands\nnpm test',
    identity: bob,
  });
  assert.equal(bobSave.memory.id, saved.memory.id);
  assert.equal(bobSave.memory.owner, 'alice');
});

test.after(async () => db.close());
