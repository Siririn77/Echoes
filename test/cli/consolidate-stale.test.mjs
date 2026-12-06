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

function json(args) {
  const result = cli(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const importFile = path.join(home, 'stale.jsonl');
fs.writeFileSync(importFile, [
  { title: 'profiles legacy deploy', body: 'profiles deployment uses rsync scripts.', kind: 'fact', scope: 'global', createdAt: '2024-03-01T00:00:00.000Z', updatedAt: '2024-03-01T00:00:00.000Z' },
  { title: 'profiles deploy pipeline', body: 'profiles deployment does not use rsync scripts.', kind: 'fact', scope: 'global', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' },
  { title: 'billing legacy deploy', body: 'billing deployment uses rsync scripts.', kind: 'constraint', scope: 'global', createdAt: '2024-03-01T00:00:00.000Z', updatedAt: '2024-03-01T00:00:00.000Z' },
  { title: 'billing deploy pipeline', body: 'billing deployment does not use rsync scripts.', kind: 'fact', scope: 'global', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' },
].map((record) => JSON.stringify(record)).join('\n') + '\n');

let applied = null;

test('import seeds two contradictory rules, one of them protected', () => {
  const result = cli(['import', importFile, '--format', 'jsonl']);
  assert.equal(result.status, 0, result.stderr);
  const listed = json(['list', '--json']).memories;
  assert.equal(listed.length, 4);
});

test('consolidate --stale lists the unprotected pair and changes nothing', () => {
  const payload = json(['consolidate', '--stale', '--json']);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.pairs.length, 1);
  const [pair] = payload.pairs;
  assert.equal(pair.old.title, 'profiles legacy deploy');
  assert.equal(pair.new.title, 'profiles deploy pipeline');
  assert.ok(pair.similarity >= 0.55);
  const old = json(['get', pair.old.id, '--json']).memories[0];
  const fresh = json(['get', pair.new.id, '--json']).memories[0];
  assert.equal(old.status, 'active');
  assert.equal(fresh.status, 'active');
  applied = pair;
});

test('consolidate --stale --apply supersedes only the listed pair', () => {
  assert.ok(applied, 'the dry run listed a pair');
  const payload = json(['consolidate', '--stale', '--apply', '--json']);
  assert.equal(payload.applied.length, 1);
  assert.equal(payload.applied[0].old.id, applied.old.id);
  assert.equal(json(['get', applied.old.id, '--json']).memories[0].status, 'superseded');
  assert.equal(json(['get', applied.new.id, '--json']).memories[0].status, 'active');
  const events = json(['log', applied.old.id, '--json']);
  const actions = (events.events ?? events.rows ?? events).map((event) => event.action);
  assert.ok(actions.includes('supersede'), `supersede event recorded, saw ${actions.join(',')}`);
});

test('the protected pair is untouched', () => {
  const listed = json(['list', '--json']).memories;
  const billing = listed.filter((memory) => memory.title.startsWith('billing '));
  assert.equal(billing.length, 2);
  for (const memory of billing) assert.equal(memory.status, 'active');
});

test('the superseded rule is gone from search', () => {
  const rows = json(['search', 'rsync', '--json']);
  const ids = rows.map((row) => row.memory.id);
  assert.ok(!ids.includes(applied.old.id));
  assert.ok(ids.includes(applied.new.id));
});
