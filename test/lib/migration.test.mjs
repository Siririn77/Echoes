import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { tempDir } from '../../scripts/test-helpers.mjs';

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, getMemories } = await import('../../lib/store.mjs');
const { searchMemories } = await import('../../lib/search.mjs');

const dir = tempDir('echoes-migration-');
const file = path.join(dir, 'memory.db');

const legacy = createClient({ url: pathToFileURL(file).href });
await legacy.batch([
  'CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  `CREATE TABLE memories (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    project_id TEXT,
    session_id TEXT,
    kind TEXT NOT NULL DEFAULT 'fact',
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    importance REAL NOT NULL DEFAULT 0.5,
    confidence REAL NOT NULL DEFAULT 0.8,
    status TEXT NOT NULL DEFAULT 'active',
    pinned INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    meta TEXT NOT NULL DEFAULT '{}',
    content_hash TEXT NOT NULL,
    valid_from TEXT,
    valid_to TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT,
    use_count INTEGER NOT NULL DEFAULT 0,
    source_session TEXT,
    source_turn TEXT,
    source_path TEXT,
    key TEXT
  )`,
  `CREATE UNIQUE INDEX idx_memories_key_active
    ON memories(scope, key) WHERE key IS NOT NULL AND status = 'active'`,
], 'write');
const now = new Date().toISOString();
await legacy.execute({
  sql: `INSERT INTO memories(
    id, scope, project_id, kind, title, body, importance, confidence, status, pinned,
    tags, meta, content_hash, created_at, updated_at, key
  ) VALUES (?, 'global', NULL, 'fact', ?, ?, 0.9, 0.8, 'active', 0, '[]', '{}', ?, ?, ?, ?)`,
  args: ['M:legacy000001', '部署配置', '部署使用 Docker Compose。', 'legacy-hash', now, now, 'deploy.target'],
});
await legacy.execute({ sql: 'INSERT INTO meta(key, value) VALUES (?, ?)', args: ['schema_version', '2'] });
await legacy.close();

test('legacy SQLite databases migrate key, meta and FTS in place', async () => {
  const db = await openDatabase(file);
  try {
    const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get('M:legacy000001');
    assert.equal(row.slot_key, 'deploy.target', 'slot_key was not backfilled from key');

    const meta = await db.prepare('SELECT meta_value FROM meta WHERE meta_key = ?').get('schema_version');
    assert.equal(meta.meta_value, '6');

    const results = await searchMemories(db, { query: '部署', ngramScanLimit: 100 });
    assert.ok(results.some((entry) => entry.memory.id === 'M:legacy000001'), 'FTS was not rebuilt');

    const replaced = await addMemory(db, {
      body: '部署使用 Kubernetes。',
      title: '部署配置',
      key: 'deploy.target',
      scope: 'global',
    });
    assert.equal(replaced.replaced, 'M:legacy000001');
    assert.equal(replaced.memory.id, 'M:legacy000001');
    const [stored] = await getMemories(db, ['M:legacy000001']);
    assert.equal(stored.body, '部署使用 Kubernetes。');
    assert.equal(stored.key, 'deploy.target');
  } finally {
    await db.close();
  }
});
