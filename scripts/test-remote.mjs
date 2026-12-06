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

async function waitFor(driver, url, label, timeoutMs = 120000) {
  const { openDatabase } = await import('../lib/db/index.mjs');
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const db = await openDatabase({ driver, url });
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
  process.env.KIMI_MEMORY_TEST_PG_URL
  || process.env.KIMI_MEMORY_TEST_MYSQL_URL
  || process.env.KIMI_MEMORY_TEST_MARIADB_URL,
);
const dockerAllowed = process.env.KIMI_MEMORY_TEST_DOCKER !== '0';

if (!provided && !dockerAllowed) {
  console.log('Remote backend tests skipped (KIMI_MEMORY_TEST_DOCKER=0 and no URLs).');
  process.exit(0);
}

if (!provided && !dockerAvailable()) {
  console.log('Docker is not available; remote backend tests skipped.');
  console.log('Set KIMI_MEMORY_TEST_PG_URL, KIMI_MEMORY_TEST_MYSQL_URL and KIMI_MEMORY_TEST_MARIADB_URL to run them against existing servers.');
  process.exit(0);
}

const tag = String(process.pid);

try {
  if (provided) {
    console.log('Using the server URLs from the environment; Docker containers are not started.');
  }
  if (!provided && !process.env.KIMI_MEMORY_TEST_PG_URL) {
    const name = `kimi-memory-pg-${tag}`;
    run(name, [
      '-e', 'POSTGRES_PASSWORD=kimimem',
      '-e', 'POSTGRES_DB=kimi_memory',
      '-p', '55432:5432',
      'postgres:16',
    ]);
    started.push({ driver: 'postgres', url: 'postgres://postgres:kimimem@127.0.0.1:55432/kimi_memory', label: 'PostgreSQL' });
  }

  if (!provided && !process.env.KIMI_MEMORY_TEST_MYSQL_URL) {
    const name = `kimi-memory-mysql-${tag}`;
    run(name, [
      '-e', 'MYSQL_ROOT_PASSWORD=kimimem',
      '-e', 'MYSQL_DATABASE=kimi_memory',
      '-e', 'MYSQL_USER=kimi',
      '-e', 'MYSQL_PASSWORD=kimimem',
      '-p', '53306:3306',
      'mysql:8',
    ]);
    started.push({ driver: 'mysql', url: 'mysql://kimi:kimimem@127.0.0.1:53306/kimi_memory', label: 'MySQL' });
  }

  if (!provided && !process.env.KIMI_MEMORY_TEST_MARIADB_URL) {
    const name = `kimi-memory-mariadb-${tag}`;
    run(name, [
      '-e', 'MARIADB_ROOT_PASSWORD=kimimem',
      '-e', 'MARIADB_DATABASE=kimi_memory',
      '-e', 'MARIADB_USER=kimi',
      '-e', 'MARIADB_PASSWORD=kimimem',
      '-p', '53307:3306',
      'mariadb:11',
    ]);
    started.push({ driver: 'mariadb', url: 'mariadb://kimi:kimimem@127.0.0.1:53307/kimi_memory', label: 'MariaDB' });
  }

  for (const backend of started) {
    console.log(`Waiting for ${backend.label}...`);
    await waitFor(backend.driver, backend.url, backend.label);
  }

  for (const backend of started) {
    if (backend.driver === 'postgres') env.KIMI_MEMORY_TEST_PG_URL = backend.url;
    if (backend.driver === 'mysql') env.KIMI_MEMORY_TEST_MYSQL_URL = backend.url;
    if (backend.driver === 'mariadb') env.KIMI_MEMORY_TEST_MARIADB_URL = backend.url;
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
