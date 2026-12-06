import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const cliPath = path.join(repoRoot, 'bin/echoes.mjs');

function cli(args) {
  return runNode(cliPath, { args, env: { KIMI_CODE_HOME: home }, cwd: repoRoot });
}

test('setup writes a private SQLite configuration', () => {
  const result = cli(['setup', '--driver', 'sqlite', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.driver, 'sqlite');
  assert.equal(payload.configured, true);

  const configFile = path.join(home, 'memory', 'config.json');
  assert.ok(fs.existsSync(configFile));
  const mode = fs.statSync(configFile).mode & 0o777;
  assert.equal(mode, 0o600);
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(config.storage.driver, 'sqlite');
});

test('setup status reports a configured backend', () => {
  const result = cli(['setup', '--status', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const status = JSON.parse(result.stdout);
  assert.equal(status.configured, true);
  assert.equal(status.driver, 'sqlite');
  assert.equal(status.source, 'config');
  assert.equal(status.envOverride, false);
});

test('setup check connects and counts rows', () => {
  const result = cli(['setup', '--check', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const check = JSON.parse(result.stdout);
  assert.equal(check.ok, true);
  assert.equal(check.driver, 'sqlite');
  assert.equal(typeof check.memories, 'number');
});

test('storage reports health and hides secrets', () => {
  const result = cli(['storage', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const storage = JSON.parse(result.stdout);
  assert.equal(storage.driver, 'sqlite');
  assert.equal(storage.connection.ok, true);
  assert.ok(!JSON.stringify(storage).includes('password": "'));
});

test('non-interactive setup without a driver explains the wizard', () => {
  const empty = tempDir();
  const result = runNode(cliPath, {
    args: ['setup', '--non-interactive'],
    env: { KIMI_CODE_HOME: empty },
    cwd: repoRoot,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /non-interactive setup requires --driver/);
});

test('setup configures a local libSQL file', () => {
  const libHome = tempDir();
  const dbFile = path.join(tempDir(), 'libsql.db');
  const result = runNode(cliPath, {
    args: ['setup', '--driver', 'libsql', '--url', `file:${dbFile}`, '--json'],
    env: { KIMI_CODE_HOME: libHome },
    cwd: repoRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.driver, 'libsql');
  assert.equal(payload.ok, true);

  const configFile = path.join(libHome, 'memory', 'config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(config.storage.driver, 'libsql');
  assert.equal(config.storage.libsql.url, `file:${dbFile}`);
  assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
});

test('setup keeps a libSQL token out of the URL', () => {
  const libHome = tempDir();
  const dbFile = path.join(tempDir(), 'libsql-token.db');
  const result = runNode(cliPath, {
    args: [
      'setup', '--driver', 'libsql', '--url', `file:${dbFile}`,
      '--token', 'not-a-real-token', '--json',
    ],
    env: { KIMI_CODE_HOME: libHome },
    cwd: repoRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.driver, 'libsql');
  assert.ok(!JSON.stringify(payload).includes('not-a-real-token'));

  const config = JSON.parse(fs.readFileSync(path.join(libHome, 'memory', 'config.json'), 'utf8'));
  assert.equal(config.storage.libsql.authToken, 'not-a-real-token');
  assert.equal(config.storage.libsql.url, `file:${dbFile}`);
});

test('setup rejects an unknown driver', () => {
  const empty = tempDir();
  const result = runNode(cliPath, {
    args: ['setup', '--driver', 'oracle', '--json'],
    env: { KIMI_CODE_HOME: empty },
    cwd: repoRoot,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown storage driver/);
});
