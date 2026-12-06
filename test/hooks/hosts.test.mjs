import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-hosts-project-');
process.env.KIMI_CODE_HOME = home;

fs.mkdirSync(path.join(home, 'memory'), { recursive: true });
fs.writeFileSync(
  path.join(home, 'memory', 'config.json'),
  JSON.stringify({
    storage: { driver: 'sqlite' },
    workspaceMode: 'single',
    workspaceConfigured: true,
    userName: 'local',
    userRole: 'admin',
    profileNudge: false,
  }),
);

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');

const db = await openDatabase();
await addMemory(db, {
  body: 'Host integration memory.',
  title: 'Host integration',
  kind: 'fact',
  scope: 'global',
  importance: 0.95,
  pinned: true,
});
await db.close();

const transcript = path.join(home, 'hosts-stop.jsonl');
fs.writeFileSync(transcript, [
  JSON.stringify({
    type: 'context.append_message',
    message: { role: 'user', origin: { kind: 'user' }, content: [{ type: 'text', text: 'update the app' }] },
  }),
  JSON.stringify({
    type: 'context.append_loop_event',
    event: { type: 'tool.call', toolCallId: 'call-edit', name: 'Edit', turnId: '1', args: { path: 'src/app.js' } },
  }),
  JSON.stringify({
    type: 'context.append_message',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
  }),
].join('\n') + '\n');

function runHook(event, host, input) {
  return runNode(path.join(repoRoot, 'bin/hook.mjs'), {
    args: [event, '--host', host],
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { KIMI_CODE_HOME: home },
  });
}

function sessionStartPayload() {
  return { session_id: 'hosts-session', cwd: projectDir, hook_event_name: 'SessionStart', source: 'startup' };
}

function stopPayload() {
  return {
    session_id: 'hosts-stop',
    cwd: projectDir,
    transcript_path: transcript,
    hook_event_name: 'Stop',
    stop_hook_active: false,
  };
}

test('Claude SessionStart carries hookEventName', () => {
  const result = runHook('session-start', 'claude', sessionStartPayload());
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(output.hookSpecificOutput.additionalContext, /Host integration/);
});

test('Codex SessionStart uses the same camelCase envelope', () => {
  const result = runHook('session-start', 'codex', sessionStartPayload());
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(output.hookSpecificOutput.additionalContext, /Host integration/);
});

test('Gemini SessionStart adds context without hookEventName', () => {
  const result = runHook('session-start', 'gemini', {
    session_id: 'hosts-gemini',
    cwd: projectDir,
    hook_event_name: 'SessionStart',
  });
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.hookSpecificOutput.hookEventName, undefined);
  assert.match(output.hookSpecificOutput.additionalContext, /Host integration/);
});

test('Cursor SessionStart uses additional_context', () => {
  const result = runHook('session-start', 'cursor', {
    conversation_id: 'hosts-cursor',
    cwd: projectDir,
    hook_event_name: 'sessionStart',
  });
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.match(output.additional_context, /Host integration/);
});

test('Cursor beforeSubmitPrompt cannot inject context and stays silent', () => {
  const result = runHook('user-prompt', 'cursor', {
    conversation_id: 'hosts-cursor',
    cwd: projectDir,
    hook_event_name: 'beforeSubmitPrompt',
    prompt: 'please remember that we use pnpm',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('Claude and Codex Stop continue with decision block', () => {
  for (const host of ['claude', 'codex']) {
    const result = runHook('stop', host, stopPayload());
    assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout.trim());
    assert.equal(output.decision, 'block');
    assert.match(output.reason, /<project_map_update>/);
  }
});

test('Gemini AfterAgent continues with decision deny', () => {
  const result = runHook('stop', 'gemini', stopPayload());
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.decision, 'deny');
  assert.match(output.reason, /<project_map_update>/);
});

test('Cursor stop returns a followup_message', () => {
  const result = runHook('stop', 'cursor', {
    ...stopPayload(),
    hook_event_name: 'stop',
    loop_count: 0,
  });
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.match(output.followup_message, /<project_map_update>/);
});

test('Cursor loop_count suppresses repeated stop nudges', () => {
  const result = runHook('stop', 'cursor', {
    ...stopPayload(),
    hook_event_name: 'stop',
    loop_count: 1,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '');
});

test('malformed input fails open on every host', () => {
  for (const host of ['claude', 'codex', 'gemini', 'cursor']) {
    const result = runHook('session-start', host, '{');
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), '');
  }
});
