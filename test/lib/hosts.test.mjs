import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

const {
  HOST_IDS,
  detectHost,
  clampContext,
  hookOutput,
  hostEventName,
  mergeHostConfig,
  normalizeHostId,
  normalizePayload,
  renderHostConfig,
  writeHostConfig,
} = await import('../../lib/hosts.mjs');

test('detectHost prefers an explicit ECHOES_HOST', () => {
  assert.equal(detectHost({ payload: {}, env: { ECHOES_HOST: 'claude' } }), 'claude');
  assert.equal(detectHost({ payload: {}, env: { ECHOES_HOST: 'gemini-cli' } }), 'gemini');
});

test('detectHost recognises payload and environment markers', () => {
  assert.equal(detectHost({ payload: { cursor_version: '1.0' }, env: {} }), 'cursor');
  assert.equal(detectHost({ payload: { hook_event_name: 'BeforeAgent' }, env: {} }), 'gemini');
  assert.equal(detectHost({ payload: { hook_event_name: 'sessionStart' }, env: {} }), 'cursor');
  assert.equal(detectHost({ payload: {}, env: { CLAUDECODE: '1' } }), 'claude');
  assert.equal(detectHost({ payload: {}, env: { CODEX_HOME: '/tmp/codex' } }), 'codex');
  assert.equal(detectHost({ payload: {}, env: {} }), 'kimi');
});

test('normalizeHostId accepts aliases and rejects unknown hosts', () => {
  assert.equal(normalizeHostId('claude-code'), 'claude');
  assert.equal(normalizeHostId('OpenCode-V2'), 'opencode');
  assert.throws(() => normalizeHostId('unknown'), /unknown host/);
});

test('normalizePayload maps Claude, Cursor and Gemini fields', () => {
  const claude = normalizePayload({
    session_id: 's1',
    cwd: '/work',
    prompt: 'hello',
    transcript_path: '/tmp/t.jsonl',
    stop_hook_active: true,
  }, { host: 'claude', event: 'stop' });
  assert.equal(claude.sessionId, 's1');
  assert.equal(claude.cwd, '/work');
  assert.equal(claude.prompt, 'hello');
  assert.equal(claude.transcriptPath, '/tmp/t.jsonl');
  assert.equal(claude.stopHookActive, true);

  const cursor = normalizePayload({
    conversation_id: 'c1',
    generation_id: 'g1',
    workspace_roots: ['/cursor-project'],
    loop_count: 1,
    prompt_response: 'done',
  }, { host: 'cursor' });
  assert.equal(cursor.sessionId, 'c1');
  assert.equal(cursor.turnId, 'g1');
  assert.equal(cursor.cwd, '/cursor-project');
  assert.equal(cursor.stopHookActive, true);
  assert.equal(cursor.responseText, 'done');

  const gemini = normalizePayload({
    hook_event_name: 'AfterAgent',
    session_id: 'g',
    prompt_response: 'answer',
    source: 'startup',
  }, { host: 'gemini' });
  assert.equal(gemini.event, 'stop');
  assert.equal(gemini.responseText, 'answer');
  assert.equal(gemini.source, 'startup');
});

test('hostEventName maps canonical events per host', () => {
  assert.equal(hostEventName('claude', 'user-prompt'), 'UserPromptSubmit');
  assert.equal(hostEventName('gemini', 'user-prompt'), 'BeforeAgent');
  assert.equal(hostEventName('gemini', 'stop'), 'AfterAgent');
  assert.equal(hostEventName('cursor', 'stop'), 'stop');
  assert.equal(hostEventName('cursor', 'pre-compact'), 'preCompact');
});

test('hookOutput emits the exact envelope for each host', () => {
  assert.deepEqual(hookOutput('kimi', 'session-start', 'ctx'), {
    hookSpecificOutput: { additionalContext: 'ctx' },
  });
  assert.deepEqual(hookOutput('claude', 'session-start', 'ctx'), {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'ctx' },
  });
  assert.deepEqual(hookOutput('claude', 'stop', 'note'), { decision: 'block', reason: 'note' });
  assert.deepEqual(hookOutput('codex', 'user-prompt', 'ctx'), {
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'ctx' },
  });
  assert.deepEqual(hookOutput('codex', 'stop', 'note'), { decision: 'block', reason: 'note' });
  assert.deepEqual(hookOutput('gemini', 'session-start', 'ctx'), {
    hookSpecificOutput: { additionalContext: 'ctx' },
  });
  assert.deepEqual(hookOutput('gemini', 'stop', 'note'), { decision: 'deny', reason: 'note' });
  assert.deepEqual(hookOutput('cursor', 'session-start', 'ctx'), { additional_context: 'ctx' });
  assert.deepEqual(hookOutput('cursor', 'stop', 'note'), { followup_message: 'note' });
  assert.equal(hookOutput('cursor', 'user-prompt', 'ctx'), null);
  assert.equal(hookOutput('opencode', 'session-start', 'ctx'), null);
  assert.equal(hookOutput('claude', 'stop', ''), null);
});

test('clampContext respects the per-host context budget', () => {
  const long = `<memory_context>\n${'x'.repeat(20000)}\n</memory_context>`;
  const clamped = clampContext(long, 'claude');
  assert.ok(clamped.length <= 10000);
  assert.ok(clamped.endsWith('…'));
  assert.equal(clampContext('short', 'claude'), 'short');
});

test('mergeHostConfig deep-merges and deduplicates arrays', () => {
  const existing = {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'old' }] }],
    },
    custom: { keep: true },
  };
  const incoming = {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'old' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'new' }] }],
    },
    mcpServers: { echoes: { command: 'node', args: ['x'] } },
  };
  const merged = mergeHostConfig(existing, incoming);
  assert.equal(merged.custom.keep, true);
  assert.equal(merged.hooks.SessionStart.length, 1);
  assert.equal(merged.hooks.Stop.length, 1);
  assert.equal(merged.mcpServers.echoes.command, 'node');
  assert.deepEqual(mergeHostConfig(merged, incoming), merged);
});

test('renderHostConfig produces host-shaped configs', () => {
  const cwd = tempDir('echoes-hosts-project-');
  const home = tempDir('echoes-hosts-home-');

  const claude = renderHostConfig('claude', { cwd, home });
  assert.equal(claude.files.length, 2);
  assert.equal(claude.files[0].path, path.join(cwd, '.claude/settings.json'));
  assert.equal(claude.files[0].data.hooks.SessionStart.length, 1);
  assert.match(claude.files[0].data.hooks.SessionStart[0].hooks[0].command, /bin\/hook\.mjs" session-start --host claude/);

  const codex = renderHostConfig('codex', { cwd, home });
  assert.equal(codex.files[0].path, path.join(cwd, '.codex/hooks.json'));
  assert.match(codex.mcpToml, /\[mcp_servers\.echoes\]/);

  const gemini = renderHostConfig('gemini', { cwd, home });
  assert.equal(gemini.files[0].data.hooks.BeforeAgent[0].hooks[0].timeout, 5000);
  assert.equal(gemini.files[0].data.mcpServers.echoes.command, 'node');

  const cursor = renderHostConfig('cursor', { cwd, home });
  assert.equal(cursor.files[0].data.version, 1);
  assert.equal(cursor.files[0].data.hooks.stop[0].loop_limit, 1);
  assert.equal(cursor.files[0].data.hooks.beforeSubmitPrompt, undefined);

  const opencode = renderHostConfig('opencode', { cwd, home });
  assert.equal(opencode.files[0].path, path.join(cwd, '.opencode/plugins/echoes.js'));
  assert.match(opencode.files[0].content, /ctx\.session\.hook\('context'/);
  assert.match(opencode.files[0].content, /experimental\.idle/);
  assert.equal(opencode.files[1].data.mcp.servers.echoes.type, 'local');
});

test('renderHostConfig respects user scope', () => {
  const cwd = tempDir('echoes-hosts-project-');
  const home = tempDir('echoes-hosts-home-');
  const claude = renderHostConfig('claude', { cwd, home, scope: 'user' });
  assert.equal(claude.files[0].path, path.join(home, '.claude/settings.json'));
  assert.equal(claude.files.length, 1);
  assert.ok(claude.notes.some((note) => /claude mcp add/.test(note)));

  const codex = renderHostConfig('codex', { cwd, home, scope: 'user', env: { CODEX_HOME: '/custom/codex' } });
  assert.equal(codex.files[0].path, '/custom/codex/hooks.json');

  const opencode = renderHostConfig('opencode', { cwd, home, scope: 'user' });
  assert.equal(opencode.files[0].path, path.join(home, '.config/opencode/plugins/echoes.js'));
});

test('writeHostConfig merges without losing existing keys and is idempotent', () => {
  const cwd = tempDir('echoes-hosts-project-');
  const home = tempDir('echoes-hosts-home-');
  const target = path.join(cwd, '.claude/settings.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify({ custom: { keep: true } }));

  writeHostConfig(renderHostConfig('claude', { cwd, home }));
  writeHostConfig(renderHostConfig('claude', { cwd, home }));

  const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(saved.custom.keep, true);
  assert.equal(saved.hooks.SessionStart.length, 1);
  assert.equal(saved.hooks.Stop.length, 1);
});

test('every supported host renders', () => {
  const cwd = tempDir('echoes-hosts-project-');
  const home = tempDir('echoes-hosts-home-');
  for (const id of HOST_IDS) {
    if (id === 'kimi') {
      assert.throws(() => renderHostConfig(id, { cwd, home }), /Kimi Code loads Echoes as a plugin/);
      continue;
    }
    const result = renderHostConfig(id, { cwd, home });
    assert.equal(result.host, id);
    assert.ok(result.files.length >= 1);
  }
});
