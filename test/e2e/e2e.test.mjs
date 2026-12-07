import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-e2e-project-');
process.env.KIMI_CODE_HOME = home;

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { projectIdFromCwd } = await import('../../lib/paths.mjs');

const projectId = projectIdFromCwd(projectDir);

fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(home, 'memory', 'config.json'),
  JSON.stringify({ secondaryLimit: 10, promptTopK: 3, autoCapture: false, storage: { driver: 'sqlite' } }),
);

const db = await openDatabase();
const main = (await addMemory(db, {
  body: 'The user prefers pnpm and asks to avoid npm.',
  title: 'Package manager: pnpm',
  kind: 'preference',
  scope: 'global',
  importance: 0.95,
  pinned: true,
})).memory;

for (let index = 0; index < 5; index += 1) {
  await addMemory(db, {
    body: `Routine project fact ${index}.`,
    title: `Routine fact ${index}`,
    scope: 'project',
    projectId,
    importance: 0.3,
  });
}

const terraform = (await addMemory(db, {
  body: 'Terraform state lives in the acme-tf S3 bucket.',
  title: 'Terraform state',
  scope: 'project',
  projectId,
  importance: 0.6,
})).memory;

const chinese = (await addMemory(db, {
  body: '部署使用 Docker Compose，配置文件在 /srv/app。',
  title: '部署配置',
  scope: 'project',
  projectId,
  importance: 0.6,
})).memory;

const globalPreference = (await addMemory(db, {
  body: 'The user prefers dark mode in terminals.',
  title: 'Dark mode',
  scope: 'global',
  importance: 0.5,
})).memory;
await db.close();

function hook(name, payload) {
  return runNode(path.join(repoRoot, 'hooks', name), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify(payload),
  });
}

test('session start injects main full text and a long secondary catalogue', () => {
  const result = hook('session-start.mjs', { session_id: 'e2e', cwd: projectDir, source: 'startup' });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;

  assert.ok(context.includes(main.body));
  assert.ok(context.indexOf('<main_memories>') < context.indexOf('<secondary_memories'));

  const lines = context.match(/^M:[0-9a-f]{12} — .+$/gm) || [];
  assert.equal(lines.length, 7);
  assert.ok(context.includes('project_name="'));
  assert.ok(context.includes('<project_scope name="'));
  assert.ok(context.includes('<global_scope>'));
  assert.ok(context.includes(`${terraform.id} — ${terraform.title}`));
  assert.ok(context.includes(`${chinese.id} — ${chinese.title}`));
  assert.ok(context.includes(`${globalPreference.id} — ${globalPreference.title}`));
  assert.match(context, /more memories not shown/);
  assert.ok(!context.includes('Routine project fact 0.'));
});

test('prompt injection adds request-relevant id lines', () => {
  const result = hook('user-prompt.mjs', {
    session_id: 'e2e-prompt',
    cwd: projectDir,
    prompt: 'where does terraform state live?',
  });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.ok(context.includes(`${terraform.id} — ${terraform.title}`));
  assert.ok(!context.includes('<main_memories>'));
  const line = context.split('\n').find((row) => row.includes(terraform.id));
  assert.ok(line.length <= 220, 'the injected line is a one-line summary, not the whole record');
});

test('prompt injection does not repeat entries already shown at session start', () => {
  const result = hook('user-prompt.mjs', {
    session_id: 'e2e',
    cwd: projectDir,
    prompt: 'where does terraform state live?',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '');
});

test('Chinese prompt injection finds the Chinese memory', () => {
  const result = hook('user-prompt.mjs', {
    session_id: 'e2e-cn',
    cwd: projectDir,
    prompt: '部署配置文件在哪里？',
  });
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.ok(context.includes(`${chinese.id} — ${chinese.title}`));
  const line = context.split('\n').find((row) => row.includes(chinese.id));
  assert.ok(line.length <= 220, 'the injected line is a one-line summary, not the whole record');
});

test('stop hook records an episode with the user prompt', async () => {
  const transcript = path.join(tempDir(), 'transcript.jsonl');
  fs.writeFileSync(transcript, [
    JSON.stringify({ role: 'user', content: 'Please remember we use Redis db 2.' }),
    JSON.stringify({ role: 'assistant', content: 'Noted.' }),
  ].join('\n'));

  const result = hook('stop.mjs', {
    session_id: 'e2e',
    turn_id: 't1',
    cwd: projectDir,
    transcript_path: transcript,
    response_text: 'Noted.',
  });
  assert.equal(result.status, 0, result.stderr);

  const check = await openDatabase();
  const episode = await check.prepare("SELECT * FROM episodes WHERE session_id = 'e2e' ORDER BY created_at DESC LIMIT 1").get();
  assert.ok(episode);
  assert.match(episode.user_prompt, /Redis db 2/);
  await check.close();
});

test('pre-compact and session-end hooks fail open', async () => {
  const transcript = path.join(tempDir(), 'transcript2.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ role: 'user', content: 'hello' }));

  const pre = hook('pre-compact.mjs', { session_id: 'e2e', cwd: projectDir, transcript_path: transcript });
  assert.equal(pre.status, 0, pre.stderr);

  const end = runNode(path.join(repoRoot, 'hooks/session-end.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'e2e', reason: 'exit' }),
  });
  assert.equal(end.status, 0, end.stderr);

  const check = await openDatabase();
  assert.ok((await check.prepare("SELECT COUNT(*) AS n FROM episodes WHERE status = 'checkpoint'").get()).n >= 1);
  assert.ok((await check.prepare('SELECT COUNT(*) AS n FROM injections').get()).n >= 2);
  await check.close();
});

test('cli export contains the seeded memories', () => {
  const file = path.join(tempDir(), 'export.jsonl');
  const result = runNode(path.join(repoRoot, 'bin/echoes.mjs'), {
    args: ['export', file],
    env: { KIMI_CODE_HOME: home },
    cwd: projectDir,
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length >= 9);
  const ids = lines.map((line) => JSON.parse(line).id);
  assert.ok(ids.includes(main.id));
  assert.ok(ids.includes(terraform.id));
});
