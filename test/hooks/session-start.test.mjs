import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('kimi-memory-project-');
process.env.KIMI_CODE_HOME = home;

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { projectIdFromCwd } = await import('../../lib/paths.mjs');

const projectId = projectIdFromCwd(projectDir);
const db = openDatabase();
const main = addMemory(db, {
  body: 'The user prefers pnpm and asks to avoid npm.',
  title: 'Package manager: pnpm',
  kind: 'preference',
  scope: 'global',
  importance: 0.95,
  pinned: true,
}).memory;
const secondary = addMemory(db, {
  body: 'Deployment uses Docker Compose in /srv/app.',
  title: 'Deploy: Docker Compose',
  scope: 'project',
  projectId,
  importance: 0.5,
}).memory;
db.close();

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
});

test('session-start writes the active project marker', () => {
  const marker = JSON.parse(fs.readFileSync(path.join(home, 'memory', 'active-project.json'), 'utf8'));
  assert.equal(marker.projectId, projectId);
  assert.equal(marker.cwd, projectDir);
});

test('session-start emits nothing for an empty database', () => {
  const emptyHome = tempDir();
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: emptyHome },
    input: JSON.stringify({ session_id: 's2', cwd: projectDir, source: 'startup' }),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('session-start fails open on malformed input', () => {
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: 'not json',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});
