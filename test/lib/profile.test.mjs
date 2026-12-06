import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

const home = tempDir();
process.env.KIMI_CODE_HOME = home;

const { openDatabase } = await import('../../lib/db.mjs');
const {
  PROFILE_SLOTS,
  profileStatus,
  saveProfile,
  profileNudge,
} = await import('../../lib/profile.mjs');

const db = await openDatabase();
after(async () => {
  await db.close();
});

test('an empty profile reports every section missing', async () => {
  const status = await profileStatus(db);
  assert.equal(status.complete, false);
  assert.deepEqual(status.missing, PROFILE_SLOTS);
  assert.match(profileNudge(status), /<memory_profile_required>/);
  assert.match(profileNudge(status), /Who are you\?/);
});

test('save writes global, pinned and protected slot memories', async () => {
  const result = await saveProfile(db, {
    user: 'Staff backend engineer focused on Node.js.',
    agent: 'Echoes, a concise and direct assistant.',
    workstyle: 'Russian, structured answers, act when safe.',
  });

  assert.equal(result.complete, true);
  assert.equal(result.saved.length, 3);
  const user = result.sections.find((section) => section.slot === 'profile.user');
  const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(user.id);
  assert.equal(row.scope, 'global');
  assert.equal(row.slot_key, 'profile.user');
  assert.equal(row.pinned, 1);
  assert.equal(row.protected, 1);
  assert.ok(row.importance >= 0.9);
  assert.equal(row.trust, 'user');
});

test('saving a section again updates the same slot in place', async () => {
  const before = await profileStatus(db);
  const beforeId = before.sections.find((section) => section.slot === 'profile.user').id;

  const result = await saveProfile(db, { user: 'Staff engineer focused on distributed systems.' });
  const afterStatus = result.sections.find((section) => section.slot === 'profile.user');
  assert.equal(afterStatus.id, beforeId);
  assert.equal(afterStatus.body, 'Staff engineer focused on distributed systems.');

  const count = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE slot_key = 'profile.user'").get();
  assert.equal(Number(count.n), 1);
});

test('a partial save reports the remaining sections', async () => {
  const partial = await openDatabase(':memory:');
  try {
    const result = await saveProfile(partial, { user: 'Only the user section.' });
    assert.equal(result.complete, false);
    assert.deepEqual(result.missing, ['profile.agent', 'profile.workstyle']);
  } finally {
    await partial.close();
  }
});

test('an empty save is rejected', async () => {
  await assert.rejects(() => saveProfile(db, {}), /requires user, agent or workstyle/);
});
