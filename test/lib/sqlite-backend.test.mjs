import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();
process.env.ECHOES_SQLITE_BACKEND = 'libsql';

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { countLocalSqliteMemories } = await import('../../lib/db/setup.mjs');

const file = path.join(tempDir('echoes-backend-'), 'memory.db');

test.after(() => {
  delete process.env.ECHOES_SQLITE_BACKEND;
});

test('file-backed sqlite falls back to libSQL and stays a sqlite adapter', async () => {
  const db = await openDatabase({ driver: 'sqlite', file });
  try {
    assert.equal(db.driver, 'sqlite');
    assert.equal(db.backend, 'libsql');
    const added = await addMemory(db, {
      body: 'The libSQL fallback stores memories in the same SQLite file.',
      title: 'Fallback backend',
      scope: 'global',
    });
    assert.ok(added.memory.id);
    const info = await db.info();
    assert.equal(info.driver, 'sqlite');
    assert.equal(info.backend, 'libsql');
    assert.equal(info.target, file);
  } finally {
    await db.close();
  }
});

test('countLocalSqliteMemories reads through the fallback', async () => {
  assert.equal(await countLocalSqliteMemories(file), 1);
});

test('in-memory sqlite works through the fallback', async () => {
  const db = await openDatabase(':memory:');
  try {
    assert.equal(db.driver, 'sqlite');
    assert.equal(db.backend, 'libsql');
    assert.equal(db.capabilities.backup, false);
    const added = await addMemory(db, {
      body: 'In-memory databases also work without node:sqlite.',
      title: 'In-memory fallback',
      scope: 'global',
    });
    assert.ok(added.memory.id);
    const info = await db.info();
    assert.equal(info.target, ':memory:');
    assert.equal(info.backend, 'libsql');
  } finally {
    await db.close();
  }
});
