import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-project-');
process.env.KIMI_CODE_HOME = home;

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { projectIdFromCwd } = await import('../../lib/paths.mjs');

const projectId = projectIdFromCwd(projectDir);
const db = await openDatabase();
const redis = (await addMemory(db, {
  body: 'Redis caching uses database 2.',
  title: 'Redis cache db',
  scope: 'project',
  projectId,
  importance: 0.6,
})).memory;
await db.close();

test('relevant prompt injects an id and description line only', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'how do we configure redis caching?' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.ok(context.includes(`${redis.id} — ${redis.title}`));
  assert.ok(!context.includes('<main_memories>'));
  const line = context.split('\n').find((row) => row.includes(redis.id));
  assert.ok(line.length <= 220, 'the injected line is a one-line summary, not the whole record');
});

test('short prompts are ignored', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'hi' }),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('irrelevant prompts inject nothing', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'quantum flux capacitor banana' }),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('corrections inject a memory feedback nudge', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'No, use pnpm instead of npm' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /<memory_feedback/);
  assert.match(context, /memory\(action="outcome"/);
  assert.match(context, /protected=true/);
});

test('confirmations inject a success nudge', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'Верно, именно так.' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /purpose="confirmation"/);
  assert.match(context, /outcome="success"/);
});

test('corrections win over confirmations', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 's1', cwd: projectDir, prompt: 'Верно, но нет — используй pnpm вместо npm' }),
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /purpose="correction"/);
  assert.doesNotMatch(context, /purpose="confirmation"/);
});

test('memory mode does not emit confirmation nudges', () => {
  const passiveHome = tempDir();
  fs.mkdirSync(path.join(passiveHome, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(passiveHome, 'memory', 'config.json'),
    JSON.stringify({ storage: { driver: 'sqlite' }, mode: 'memory' }),
    { mode: 0o600 },
  );
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: passiveHome },
    input: JSON.stringify({ session_id: 's-mode', cwd: projectDir, prompt: 'Верно, именно так.' }),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('malformed input fails open', () => {
  const result = runNode(path.join(repoRoot, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: 'not json',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});
