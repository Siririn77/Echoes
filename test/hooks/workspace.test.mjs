import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const project = tempDir('echoes-workspace-project-');
const cliPath = path.join(repoRoot, 'bin/echoes.mjs');

function cli(args) {
  return runNode(cliPath, { args, env: { KIMI_CODE_HOME: home }, cwd: repoRoot });
}

function sessionStart() {
  const result = runNode(path.join(repoRoot, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'workspace', cwd: project, source: 'startup' }),
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout).hookSpecificOutput.additionalContext : '';
}

test('workspace nudge waits for storage setup', () => {
  const context = sessionStart();
  assert.ok(context.includes('<memory_setup_required>'));
  assert.ok(!context.includes('<memory_workspace_required>'));
});

test('workspace nudge appears after setup and disappears once chosen', () => {
  const setup = cli(['setup', '--driver', 'sqlite', '--json']);
  assert.equal(setup.status, 0, setup.stderr);
  assert.ok(sessionStart().includes('<memory_workspace_required>'));

  const chosen = cli(['workspace', '--workspace', 'single', '--user', 'alex', '--json']);
  assert.equal(chosen.status, 0, chosen.stderr);
  assert.equal(JSON.parse(chosen.stdout).mode, 'single');

  const context = sessionStart();
  assert.ok(!context.includes('<memory_workspace_required>'));
  assert.ok(context.includes('<memory_mode'));
});

test('team workspace reports identity and claims legacy rows', () => {
  const set = cli(['workspace', '--workspace', 'team', '--user', 'alice', '--team', 'acme', '--role', 'member', '--json']);
  assert.equal(set.status, 0, set.stderr);
  const status = JSON.parse(set.stdout);
  assert.equal(status.mode, 'team');
  assert.equal(status.user, 'alice');
  assert.equal(status.team, 'acme');
  assert.equal(status.role, 'member');
  assert.equal(typeof status.claimed.claimed, 'number');

  const current = cli(['workspace', '--json']);
  const payload = JSON.parse(current.stdout);
  assert.equal(payload.mode, 'team');
  assert.equal(payload.user, 'alice');
  assert.equal(payload.team, 'acme');
});
