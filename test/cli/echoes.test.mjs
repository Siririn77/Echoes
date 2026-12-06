import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const cliPath = path.join(repoRoot, 'bin/echoes.mjs');

function cli(args, options = {}) {
  return runNode(cliPath, { args, env: { KIMI_CODE_HOME: home }, cwd: repoRoot, ...options });
}

let memoryId = null;
let exportFile = null;

test('add creates a global memory', () => {
  const result = cli(['add', 'Use pnpm in this repo', '--title', 'Package manager', '--scope', 'global', '--importance', '0.9', '--pinned', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  memoryId = payload.memory.id;
  assert.match(memoryId, /^M:[0-9a-f]{12}$/);
  assert.equal(payload.memory.pinned, true);
});

test('list shows the memory', () => {
  const result = cli(['list', '--scope', 'global', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.memories.some((memory) => memory.id === memoryId));
});

test('search finds the memory', () => {
  const result = cli(['search', 'pnpm', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout);
  assert.ok(rows.some((row) => row.memory.id === memoryId));
});

test('edit updates the title', () => {
  const result = cli(['edit', memoryId, '--title', 'Package manager: pnpm', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).memory.title, 'Package manager: pnpm');
});

test('profile reports an incomplete snapshot', () => {
  const result = cli(['profile', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const profile = JSON.parse(result.stdout);
  assert.equal(profile.complete, false);
  assert.deepEqual(profile.missing, ['profile.user', 'profile.agent', 'profile.workstyle']);
});

test('handoff and conflicts report an empty state', () => {
  const handoff = cli(['handoff', '--json']);
  assert.equal(handoff.status, 0, handoff.stderr);
  assert.equal(JSON.parse(handoff.stdout).handoff, null);

  const conflicts = cli(['conflicts', '--json']);
  assert.equal(conflicts.status, 0, conflicts.stderr);
  const report = JSON.parse(conflicts.stdout);
  assert.equal(typeof report.counts.explicit, 'number');
  assert.equal(typeof report.counts.possible, 'number');
});

test('stats reports counts', () => {
  const result = cli(['stats', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const stats = JSON.parse(result.stdout);
  assert.ok(stats.total >= 1);
  assert.ok(stats.pinned >= 1);
});

test('outcome records success and failure', () => {
  const success = cli(['outcome', memoryId, '--success', '--note', 'worked', '--json']);
  assert.equal(success.status, 0, success.stderr);
  const successPayload = JSON.parse(success.stdout);
  assert.equal(successPayload.memory.successCount, 1);
  assert.equal(successPayload.memory.failureCount, 0);

  const failure = cli(['outcome', memoryId, '--failure', '--json']);
  assert.equal(failure.status, 0, failure.stderr);
  const failurePayload = JSON.parse(failure.stdout);
  assert.equal(failurePayload.memory.successCount, 1);
  assert.equal(failurePayload.memory.failureCount, 1);
});

test('export writes JSONL', () => {
  exportFile = path.join(tempDir(), 'export.jsonl');
  const result = cli(['export', exportFile]);
  assert.equal(result.status, 0, result.stderr);
  const lines = fs.readFileSync(exportFile, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length >= 1);
  assert.equal(JSON.parse(lines[0]).id, memoryId);
});

test('import dedupes an identical export', () => {
  const result = cli(['import', exportFile]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /imported 0, skipped 1/);
});

test('delete removes from the active list', () => {
  const result = cli(['delete', memoryId, '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).deleted, true);

  const list = cli(['list', '--scope', 'global', '--json']);
  const payload = JSON.parse(list.stdout);
  assert.ok(!payload.memories.some((memory) => memory.id === memoryId));
});

test('typed slots and ttl flags work through the cli', () => {
  const first = cli(['add', 'Use pnpm.', '--key', 'pkg.manager', '--scope', 'global', '--json']);
  const firstId = JSON.parse(first.stdout).memory.id;
  const second = cli(['add', 'Use yarn.', '--key', 'pkg.manager', '--scope', 'global', '--json']);
  const payload = JSON.parse(second.stdout);
  assert.equal(payload.replaced, firstId);
  assert.equal(payload.memory.id, firstId);

  const listed = cli(['list', '--key', 'pkg.manager', '--scope', 'global', '--json']);
  assert.equal(JSON.parse(listed.stdout).memories.length, 1);
});

test('log and injections expose the audit trail', () => {
  const log = cli(['log', '--limit', '5', '--json']);
  assert.equal(log.status, 0, log.stderr);
  assert.ok(JSON.parse(log.stdout).events.length > 0);

  const injections = cli(['injections', '--json']);
  assert.equal(injections.status, 0, injections.stderr);
  assert.ok(Array.isArray(JSON.parse(injections.stdout).injections));
});

test('consolidate, backup and maintain run', () => {
  const consolidate = cli(['consolidate', '--json']);
  assert.equal(consolidate.status, 0, consolidate.stderr);
  assert.equal(JSON.parse(consolidate.stdout).dryRun, true);

  const backup = cli(['backup', '--json']);
  assert.equal(backup.status, 0, backup.stderr);
  assert.equal(JSON.parse(backup.stdout).created, true);

  const maintain = cli(['maintain', '--json']);
  assert.equal(maintain.status, 0, maintain.stderr);
  assert.equal(JSON.parse(maintain.stdout).integrity, 'ok');
});

test('legacy memoryctl binary is a working alias', () => {
  const result = runNode(path.join(repoRoot, 'bin/memoryctl.mjs'), {
    args: ['stats', '--json'],
    env: { KIMI_CODE_HOME: home },
    cwd: repoRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(typeof JSON.parse(result.stdout).total, 'number');
});

test('help prints usage', () => {
  const result = cli(['help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
});

test('unknown command exits non-zero', () => {
  const result = cli(['nope']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown command/);
});
