#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const containers = [];
const env = { ...process.env };
const started = [];

function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', ...options });
}

function dockerAvailable() {
  return docker(['info']).status === 0;
}

function run(name, args) {
  const result = docker(['run', '-d', '--rm', '--name', name, ...args]);
  if (result.status !== 0) {
    throw new Error(`failed to start ${name}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  containers.push(name);
  return name;
}

async function waitFor(driver, url, label, timeoutMs = 120000, authToken = undefined) {
  const { openDatabase } = await import('../lib/db/index.mjs');
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const db = await openDatabase({ driver, url, authToken });
      try {
        await db.get('SELECT 1 AS ok');
      } finally {
        await db.close();
      }
      return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`${label} did not become ready: ${lastError?.message}`);
}

function cleanup() {
  for (const name of containers) {
    docker(['rm', '-f', name]);
  }
}

const provided = Boolean(
  process.env.ECHOES_TEST_PG_URL
  || process.env.ECHOES_TEST_MYSQL_URL
  || process.env.ECHOES_TEST_MARIADB_URL
  || process.env.ECHOES_TEST_LIBSQL_URL
  || process.env.ECHOES_TEST_COCKROACH_URL
  || process.env.ECHOES_TEST_YUGABYTE_URL,
);
const dockerAllowed = process.env.ECHOES_TEST_DOCKER !== '0';

if (!provided && !dockerAllowed) {
  console.log('Remote backend tests skipped (ECHOES_TEST_DOCKER=0 and no URLs).');
  process.exit(0);
}

if (!provided && !dockerAvailable()) {
  console.log('Docker is not available; remote backend tests skipped.');
  console.log('Set ECHOES_TEST_PG_URL, ECHOES_TEST_MYSQL_URL, ECHOES_TEST_MARIADB_URL, ECHOES_TEST_LIBSQL_URL, ECHOES_TEST_COCKROACH_URL or ECHOES_TEST_YUGABYTE_URL to run them against existing servers.');
  process.exit(0);
}

const tag = String(process.pid);

try {
  if (provided) {
    console.log('Using the server URLs from the environment; Docker containers are not started.');
    const providedBackends = [
      ['ECHOES_TEST_PG_URL', 'postgres', 'PostgreSQL'],
      ['ECHOES_TEST_COCKROACH_URL', 'postgres', 'CockroachDB'],
      ['ECHOES_TEST_YUGABYTE_URL', 'postgres', 'YugabyteDB'],
      ['ECHOES_TEST_MYSQL_URL', 'mysql', 'MySQL'],
      ['ECHOES_TEST_MARIADB_URL', 'mariadb', 'MariaDB'],
      ['ECHOES_TEST_LIBSQL_URL', 'libsql', 'libSQL'],
    ].filter(([envName]) => process.env[envName]);

    for (const [envName, driver, label] of providedBackends) {
      console.log(`Waiting for ${label}...`);
      await waitFor(driver, process.env[envName], label, 120000, process.env.ECHOES_TEST_LIBSQL_TOKEN);
    }
  }
  if (!provided && !process.env.ECHOES_TEST_PG_URL) {
    const name = `echoes-pg-${tag}`;
    run(name, [
      '-e', 'POSTGRES_PASSWORD=kimimem',
      '-e', 'POSTGRES_DB=echoes',
      '-p', '55432:5432',
      'postgres:16',
    ]);
    started.push({ driver: 'postgres', url: 'postgres://postgres:kimimem@127.0.0.1:55432/echoes', label: 'PostgreSQL' });
  }

  if (!provided && !process.env.ECHOES_TEST_MYSQL_URL) {
    const name = `echoes-mysql-${tag}`;
    run(name, [
      '-e', 'MYSQL_ROOT_PASSWORD=kimimem',
      '-e', 'MYSQL_DATABASE=echoes',
      '-e', 'MYSQL_USER=kimi',
      '-e', 'MYSQL_PASSWORD=kimimem',
      '-p', '53306:3306',
      'mysql:8',
    ]);
    started.push({ driver: 'mysql', url: 'mysql://kimi:kimimem@127.0.0.1:53306/echoes', label: 'MySQL' });
  }

  if (!provided && !process.env.ECHOES_TEST_MARIADB_URL) {
    const name = `echoes-mariadb-${tag}`;
    run(name, [
      '-e', 'MARIADB_ROOT_PASSWORD=kimimem',
      '-e', 'MARIADB_DATABASE=echoes',
      '-e', 'MARIADB_USER=kimi',
      '-e', 'MARIADB_PASSWORD=kimimem',
      '-p', '53307:3306',
      'mariadb:11',
    ]);
    started.push({ driver: 'mariadb', url: 'mariadb://kimi:kimimem@127.0.0.1:53307/echoes', label: 'MariaDB' });
  }

  for (const backend of started) {
    console.log(`Waiting for ${backend.label}...`);
    await waitFor(backend.driver, backend.url, backend.label);
  }

  for (const backend of started) {
    if (backend.driver === 'postgres') env.ECHOES_TEST_PG_URL = backend.url;
    if (backend.driver === 'mysql') env.ECHOES_TEST_MYSQL_URL = backend.url;
    if (backend.driver === 'mariadb') env.ECHOES_TEST_MARIADB_URL = backend.url;
  }

  const result = spawnSync(process.execPath, ['--test', 'test/remote/remote.test.mjs'], {
    stdio: 'inherit',
    env,
    cwd: new URL('..', import.meta.url),
  });
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup();
}
