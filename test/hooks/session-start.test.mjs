import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-project-');
process.env.KIMI_CODE_HOME = home;

fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(home, 'memory', 'config.json'),
  JSON.stringify({ storage: { driver: 'sqlite' } }),
);

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, recordOutcome } = await import('../../lib/store.mjs');
const { projectIdFromCwd } = await import('../../lib/paths.mjs');

const projectId = projectIdFromCwd(projectDir);
const db = await openDatabase();
const main = (await addMemory(db, {
  body: 'The user prefers pnpm and asks to avoid npm.',
  title: 'Package manager: pnpm',
  kind: 'preference',
  scope: 'global',
  importance: 0.95,
  pinned: true,
})).memory;
const secondary = (await addMemory(db, {
  body: 'Deployment uses Docker Compose in /srv/app.',
  title: 'Deploy: Docker Compose',
  scope: 'project',
  projectId,
  importance: 0.5,
})).memory;
await db.close();

test('session-start emits main full text and secondary id lines', () => {
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout.trim());
  const context = payload.hookSpecificOutput.additionalContext;
  assert.ok(context.includes(main.body));
  assert.ok(context.includes(secondary.body) === false);
  assert.ok(context.includes(`${secondary.id} — ${secondary.title}`));
  assert.ok(context.indexOf('<main_memories>') < context.indexOf('<secondary_memories'));
  assert.ok(!context.includes('<memory_setup_required>'));
});

test('session-start writes the active project marker', () => {
  const marker = JSON.parse(fs.readFileSync(path.join(home, 'memory', 'active-project.json'), 'utf8'));
  assert.equal(marker.projectId, projectId);
  assert.equal(marker.cwd, projectDir);
});

test('session-start asks the agent to configure storage on a fresh install', () => {
  const freshHome = tempDir();
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: freshHome },
    input: JSON.stringify({ session_id: 's3', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.ok(context.includes('<memory_setup_required>'));
  assert.ok(context.includes('SQLite'));
  assert.ok(context.includes('libSQL'));
  assert.ok(context.includes('PostgreSQL'));
  assert.ok(context.includes('MySQL'));
  assert.ok(context.includes('MariaDB'));
  assert.ok(context.includes('setup'));
});

test('session-start asks for the profile on an empty configured database', () => {
  const emptyHome = tempDir();
  fs.mkdirSync(path.join(emptyHome, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(emptyHome, 'memory', 'config.json'),
    JSON.stringify({ storage: { driver: 'sqlite' } }),
  );
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: emptyHome },
    input: JSON.stringify({ session_id: 's2', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /<memory_profile_required>/);
  assert.match(context, /<project_map_required>/);
  assert.match(context, /<memory_mode mode="sovereign">/);
  assert.match(context, /Who are you\?/);
});

test('memory mode is passive and does not nudge profile or map', () => {
  const passiveHome = tempDir();
  fs.mkdirSync(path.join(passiveHome, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(passiveHome, 'memory', 'config.json'),
    JSON.stringify({ storage: { driver: 'sqlite' }, mode: 'memory' }),
    { mode: 0o600 },
  );
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: passiveHome },
    input: JSON.stringify({ session_id: 's-mode', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /<memory_mode mode="memory">/);
  assert.doesNotMatch(context, /<memory_profile_required>/);
  assert.doesNotMatch(context, /<project_map_required>/);
});

test('session-start nudges reflection after failure feedback', async () => {
  const db2 = await openDatabase();
  const { memory } = await addMemory(db2, {
    body: 'A lesson that failed.',
    title: 'Failed lesson',
    kind: 'lesson',
    scope: 'project',
    projectId,
    importance: 0.6,
  });
  await recordOutcome(db2, memory.id, { outcome: 'failure' });
  await db2.close();

  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's4', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /failure feedback/);
  assert.match(context, /echoes:reflect/);
});

test('session-start stops nudging once the profile is complete', async () => {
  const { saveProfile } = await import('../../lib/profile.mjs');
  const profileDb = await openDatabase();
  try {
    await saveProfile(profileDb, {
      user: 'Staff backend engineer focused on Node.js.',
      agent: 'Echoes, a concise assistant.',
      workstyle: 'Russian, structured answers, act when safe.',
    });
  } finally {
    await profileDb.close();
  }

  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's5', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(context, /<memory_profile_required>/);
  assert.ok(context.includes('Staff backend engineer focused on Node.js.'));
});

test('session-start stops nudging once the project map is saved', async () => {
  const { saveProjectMap } = await import('../../lib/project-map.mjs');
  const mapDb = await openDatabase();
  try {
    await saveProjectMap(mapDb, {
      projectId,
      body: '# Project map\n## Layout\nlib/ — core',
    });
  } finally {
    await mapDb.close();
  }

  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's6', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(context, /<project_map_required>/);
  assert.match(context, /<project_map/);
  assert.ok(context.includes('lib/ — core'));
});

test('session-start fails open on malformed input', () => {
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: 'not json',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});
