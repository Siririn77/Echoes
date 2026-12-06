import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

const { openDatabase } = await import('../../lib/db.mjs');
const {
  addMemory,
  getMemories,
  deleteMemory,
  memoryStats,
  recordOutcome,
} = await import('../../lib/store.mjs');
const { searchMemories } = await import('../../lib/search.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { buildSessionStartContext } = await import('../../lib/inject.mjs');

const dir = tempDir('echoes-libsql-');
const url = `file:${path.join(dir, 'memory.db')}`;
const db = await openDatabase({ driver: 'libsql', url });
const projectId = 'libsql001122';

test('opens a local libSQL file with the SQLite dialect', async () => {
  const info = await db.info();
  assert.equal(info.driver, 'libsql');
  assert.equal(info.dialect, 'sqlite');
  assert.equal(info.schemaVersion, 7);
  assert.equal(typeof db.capabilities.fts, 'boolean');
});

test('stores, searches and injects memories through libSQL', async () => {
  const main = (await addMemory(db, {
    body: 'The user prefers pnpm and asks to avoid npm.',
    title: 'Package manager: pnpm',
    kind: 'preference',
    scope: 'global',
    importance: 0.95,
    pinned: true,
  })).memory;

  const chinese = (await addMemory(db, {
    body: '部署使用 Docker Compose，配置文件在 /srv/app。',
    title: '部署配置',
    scope: 'project',
    projectId,
    importance: 0.6,
  })).memory;

  const results = await searchMemories(db, { query: '部署', projectId });
  assert.ok(results.some((row) => row.memory.id === chinese.id), 'Chinese search failed');

  const session = await buildSessionStartContext(db, {
    sessionId: 'libsql-test',
    projectId,
    projectName: 'LibsqlDemo',
    config: { ...DEFAULT_CONFIG, secondaryLimit: 20, promptTopK: 3 },
  });
  assert.ok(session.context.includes(main.body), 'main memory missing');
  assert.ok(session.context.includes(`${chinese.id} — ${chinese.title}`), 'secondary memory missing');
  assert.ok(session.context.includes('<project_scope name="LibsqlDemo">'));

  const outcome = await recordOutcome(db, chinese.id, { outcome: 'success', note: 'found it' });
  assert.equal(outcome.memory.successCount, 1);

  const stats = await memoryStats(db);
  assert.equal(stats.driver, 'libsql');
  assert.ok(stats.total >= 2);
  assert.ok(stats.successTotal >= 1);
});

test('typed slots replace in place and soft delete persists', async () => {
  const first = (await addMemory(db, {
    body: 'Use pnpm for this repository.',
    title: 'Package manager',
    key: 'pkg.manager',
    scope: 'project',
    projectId,
  })).memory;

  const second = await addMemory(db, {
    body: 'Use yarn for this repository.',
    title: 'Package manager',
    key: 'pkg.manager',
    scope: 'project',
    projectId,
  });
  assert.equal(second.replaced, first.id);
  assert.equal(second.memory.id, first.id);
  assert.equal(second.memory.body, 'Use yarn for this repository.');

  await deleteMemory(db, second.memory.id);
  assert.equal((await getMemories(db, [second.memory.id]))[0].status, 'deleted');
});

test('local libSQL backups use VACUUM INTO', async () => {
  const backupDir = path.join(dir, 'backups');
  const result = await db.backup({ dir: backupDir, keep: 2 });
  assert.equal(result.created, true);
  assert.ok(result.file);
  assert.ok(fs.existsSync(result.file));
});

test.after(async () => db.close());
