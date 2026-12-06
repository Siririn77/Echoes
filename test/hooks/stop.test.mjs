import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-stop-project-');
process.env.KIMI_CODE_HOME = home;

fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(home, 'memory', 'config.json'),
  JSON.stringify({ storage: { driver: 'sqlite' } }),
);

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, recordInjection } = await import('../../lib/store.mjs');
const { projectIdFromCwd } = await import('../../lib/paths.mjs');

const projectId = projectIdFromCwd(projectDir);
const db = await openDatabase();
const lesson = (await addMemory(db, {
  body: 'The memories db command fails with exit code 2; run node --test instead.',
  title: 'Memories db fails with exit code 2',
  kind: 'lesson',
  scope: 'project',
  projectId,
  importance: 0.7,
})).memory;
await recordInjection(db, {
  sessionId: 'stop-fail',
  reason: 'user_prompt',
  ids: [lesson.id],
  bytes: 40,
});
await db.close();

function writeTranscript(name, records) {
  const file = path.join(home, name);
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  return file;
}

function user(text) {
  return {
    type: 'context.append_message',
    message: { role: 'user', origin: { kind: 'user' }, content: [{ type: 'text', text }] },
  };
}

function assistant(text) {
  return {
    type: 'context.append_message',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  };
}

function tool(isError, output) {
  return {
    type: 'context.append_loop_event',
    event: { type: 'tool.result', result: { isError, output } },
  };
}

function toolCall(name, args, turnId = '1') {
  return {
    type: 'context.append_loop_event',
    event: { type: 'tool.call', toolCallId: `call-${name}-${turnId}`, name, turnId, args },
  };
}

function runStop(payload) {
  return runNode(path.join(repoRoot, 'hooks/stop.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify(payload),
  });
}

const failureTranscript = writeTranscript('failure.jsonl', [
  user('run the memory tests'),
  tool(true, '---memories db---\nCommand failed with exit code: 2.'),
  assistant('The command failed.'),
]);

test('stop hook turns failure evidence into a memory nudge', () => {
  const result = runStop({
    session_id: 'stop-fail',
    cwd: projectDir,
    transcript_path: failureTranscript,
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /<memory_feedback[^>]*purpose="failure-evidence"/);
  assert.match(context, /exit code 2/);
  assert.ok(context.includes(lesson.id));
  assert.match(context, /memory\(action="outcome"/);
});

test('the same evidence is not nudged twice', () => {
  const result = runStop({
    session_id: 'stop-fail',
    cwd: projectDir,
    transcript_path: failureTranscript,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('successful tool results do not trigger a nudge', () => {
  const transcript = writeTranscript('success.jsonl', [
    user('run the memory tests'),
    tool(false, 'ok'),
    assistant('All good.'),
  ]);
  const result = runStop({
    session_id: 'stop-success',
    cwd: projectDir,
    transcript_path: transcript,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('a repeated user prompt triggers a nudge', () => {
  const transcript = writeTranscript('repeat.jsonl', [
    user('How should I configure the deployment for production?'),
    assistant('Use Docker Compose.'),
    user('How should I configure the deployment for production?'),
  ]);
  const result = runStop({
    session_id: 'stop-repeat',
    cwd: projectDir,
    transcript_path: transcript,
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /asked something very similar/);
});

test('repeated prompts are detected across transcripts in one session', () => {
  const first = writeTranscript('repeat-a.jsonl', [
    user('How should I configure deployment for production?'),
  ]);
  const second = writeTranscript('repeat-b.jsonl', [
    user('How should I configure deployment for production?'),
  ]);

  runStop({ session_id: 'stop-repeat-db', cwd: projectDir, transcript_path: first });
  const result = runStop({ session_id: 'stop-repeat-db', cwd: projectDir, transcript_path: second });

  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /asked something very similar/);
});

test('code edits trigger a project map update nudge', () => {
  const transcript = writeTranscript('map-edit.jsonl', [
    user('update the app'),
    toolCall('Edit', { path: 'src/app.js' }),
    assistant('Done.'),
  ]);
  const result = runStop({
    session_id: 'stop-map',
    cwd: projectDir,
    transcript_path: transcript,
  });
  assert.equal(result.status, 0);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert.match(context, /<project_map_update>/);
  assert.match(context, /src\/app\.js/);
});

test('prose edits do not trigger the project map nudge', () => {
  const transcript = writeTranscript('map-prose.jsonl', [
    user('update the docs'),
    toolCall('Write', { path: 'README.md' }),
    assistant('Done.'),
  ]);
  const result = runStop({
    session_id: 'stop-map-prose',
    cwd: projectDir,
    transcript_path: transcript,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('memory mode does not emit failure evidence', () => {
  const passiveHome = tempDir();
  fs.mkdirSync(path.join(passiveHome, 'memory'), { recursive: true });
  fs.writeFileSync(
    path.join(passiveHome, 'memory', 'config.json'),
    JSON.stringify({ storage: { driver: 'sqlite' }, mode: 'memory' }),
    { mode: 0o600 },
  );
  const transcript = writeTranscript('passive-failure.jsonl', [
    user('run the memory tests'),
    tool(true, 'Command failed with exit code: 2.'),
  ]);
  const result = runNode(path.join(repoRoot, 'hooks/stop.mjs'), {
    env: { KIMI_CODE_HOME: passiveHome },
    input: JSON.stringify({
      session_id: 'stop-passive',
      cwd: projectDir,
      transcript_path: transcript,
    }),
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('malformed transcripts fail open', () => {
  const transcript = path.join(home, 'malformed.jsonl');
  fs.writeFileSync(transcript, 'not json\n{"type":\n');
  const result = runStop({
    session_id: 'stop-malformed',
    cwd: projectDir,
    transcript_path: transcript,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});
