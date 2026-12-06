import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

const home = tempDir();
process.env.KIMI_CODE_HOME = home;
fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(home, 'memory', 'config.json'),
  JSON.stringify({ storage: { driver: 'sqlite' } }),
  { mode: 0o600 },
);

const { openDatabase } = await import('../../lib/db.mjs');
const { SCHEMA_VERSION } = await import('../../lib/db/schema.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { saveProfile } = await import('../../lib/profile.mjs');
const { saveHandoff } = await import('../../lib/handoff.mjs');
const { saveProjectMap } = await import('../../lib/project-map.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { runDoctor } = await import('../../lib/doctor.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

after(async () => db.close());

test('doctor reports a healthy, complete setup', async () => {
  await addMemory(db, {
    body: 'The user prefers pnpm.',
    title: 'Package manager',
    scope: 'global',
    importance: 0.9,
  });
  await saveProfile(db, {
    user: 'Staff engineer.',
    agent: 'Echoes.',
    workstyle: 'Direct answers.',
  });
  await saveHandoff(db, { projectId, body: 'Goal: verify doctor.' });
  await saveProjectMap(db, { projectId, body: '# Project map\nlib/ — core' });

  const report = await runDoctor(db, { config: DEFAULT_CONFIG, projectId });
  assert.equal(report.ok, true);
  assert.equal(report.schemaVersion, SCHEMA_VERSION);
  assert.equal(report.profile.complete, true);
  assert.equal(report.handoff.stale, false);
  assert.equal(report.checks.find((check) => check.name === 'project map').detail, 'fresh');
  assert.equal(report.checks.find((check) => check.name === 'connection').ok, true);
  assert.equal(report.stats.total >= 4, true);
});

test('doctor deep mode reports conflicts', async () => {
  await addMemory(db, {
    body: 'Use pnpm for package management.',
    title: 'Use pnpm',
    scope: 'project',
    projectId,
    importance: 0.8,
  });
  await addMemory(db, {
    body: 'Never use pnpm for package management.',
    title: 'Do not use pnpm',
    scope: 'project',
    projectId,
    importance: 0.8,
  });

  const report = await runDoctor(db, { config: DEFAULT_CONFIG, projectId, deep: true });
  assert.equal(report.conflicts.explicit, 0);
  assert.ok(report.conflicts.possible >= 1);
  assert.ok(report.warnings.some((warning) => warning.includes('conflict')));
});
