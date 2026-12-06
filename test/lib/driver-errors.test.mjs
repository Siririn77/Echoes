import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../lib/db/index.mjs';

test('PostgreSQL driver loads and reports an unreachable server', async () => {
  await assert.rejects(
    async () => openDatabase({ driver: 'postgres', url: 'postgres://user:pass@127.0.0.1:1/kimi' }),
    /refused|ECONNREFUSED|connect/i,
  );
});

test('MySQL driver loads and reports an unreachable server', async () => {
  await assert.rejects(
    async () => openDatabase({ driver: 'mysql', url: 'mysql://user:pass@127.0.0.1:1/kimi' }),
    /refused|ECONNREFUSED|connect/i,
  );
});

test('MariaDB driver loads and reports an unreachable server', async () => {
  await assert.rejects(
    async () => openDatabase({ driver: 'mariadb', url: 'mariadb://user:pass@127.0.0.1:1/kimi' }),
    /refused|ECONNREFUSED|connect/i,
  );
});

test('libSQL driver requires a URL', async () => {
  await assert.rejects(
    async () => openDatabase({ driver: 'libsql' }),
    /requires a URL/i,
  );
});
