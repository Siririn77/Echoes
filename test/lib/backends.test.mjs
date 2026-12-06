import test from 'node:test';
import assert from 'node:assert/strict';

import { buildConfig } from '../../lib/db/mysql.mjs';
import { tableStatements, vectorColumn } from '../../lib/db/schema.mjs';
import { rowToMemory } from '../../lib/store.mjs';

test('mysql 8 password handshake is allowed over plain tcp', () => {
  const config = buildConfig({ url: 'mysql://kimi:secret@127.0.0.1:3306/echoes' });
  assert.equal(config.ssl, false);
  assert.equal(
    config.allowPublicKeyRetrieval ?? !config.ssl,
    true,
    'caching_sha2_password needs the server key over plain tcp; without this MySQL 8 refuses every connection',
  );
});

test('plain tcp handshake can be refused explicitly', () => {
  const config = buildConfig({ url: 'mysql://kimi:secret@127.0.0.1:3306/echoes', allowPublicKeyRetrieval: false });
  assert.equal(config.allowPublicKeyRetrieval, false);
});

test('tls connections do not need the plaintext key fetch', () => {
  const config = buildConfig({ url: 'mysql://kimi:secret@127.0.0.1:3306/echoes?sslmode=require' });
  assert.equal(config.ssl, true);
  assert.equal(config.allowPublicKeyRetrieval ?? !config.ssl, false);
});

test('the vector column is quoted on mysql dialects', () => {
  const statements = tableStatements('mysql').join('\n');
  assert.ok(statements.includes('`vector` TEXT NOT NULL'), 'MariaDB 11.7+ reserves VECTOR and rejects the bare column name');
  assert.ok(!/^\s+vector TEXT NOT NULL/m.test(statements), 'an unquoted vector column must not survive');
  assert.equal(vectorColumn('postgres'), 'vector');
  assert.equal(vectorColumn('sqlite'), 'vector');
});

test('int8 counts from pg and cockroach arrive as numbers', () => {
  const memory = rowToMemory({
    id: 'M:x',
    scope: 'project:p',
    kind: 'fact',
    title: 't',
    body: 'b',
    status: 'active',
    use_count: '3',
    injected_count: '2',
    expanded_count: '1',
    success_count: '1',
    failure_count: '0',
  });
  assert.equal(memory.useCount, 3);
  assert.equal(memory.injectedCount, 2);
  assert.equal(memory.expandedCount, 1);
  assert.equal(memory.successCount, 1);
  assert.equal(memory.failureCount, 0);
});
