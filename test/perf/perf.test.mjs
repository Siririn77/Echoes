import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { buildSessionStartContext } = await import('../../lib/inject.mjs');
const { searchMemories } = await import('../../lib/search.mjs');

const db = await openDatabase(':memory:');
const now = new Date().toISOString();

const INSERT = `INSERT INTO memories(
    id, scope, project_id, session_id, kind, title, body, importance, confidence,
    status, pinned, tags, meta, content_hash, created_at, updated_at, trust,
    suspicious, injected_count, expanded_count
  ) VALUES (?, 'global', NULL, NULL, 'fact', ?, ?, ?, 0.8, 'active', 0, '[]', '{}', ?, ?, ?, 'agent', 0, 0, 0)`;

await db.transaction(async (tx) => {
  for (let index = 0; index < 10000; index += 1) {
    const id = `M:${index.toString(16).padStart(12, '0')}`;
    await tx.run(INSERT, [
      id,
      `Fact ${index}`,
      `Body of fact ${index} mentioning topic ${index % 100}.`,
      0.4 + (index % 60) / 100,
      `hash-${index}`,
      now,
      now,
    ]);
  }
  await tx.run(INSERT, [
    'M:ffffffffffff',
    '部署配置',
    '部署使用 Docker Compose，配置文件在 /srv/app。',
    0.9,
    'hash-zh',
    now,
    now,
  ]);
});

test('Chinese search stays fast on 10k memories', async () => {
  const started = performance.now();
  const results = await searchMemories(db, { query: '部署', ngramScanLimit: 2000 });
  const elapsed = performance.now() - started;
  assert.ok(results.some((result) => result.memory.id === 'M:ffffffffffff'));
  assert.ok(elapsed < 500, `Chinese search took ${elapsed.toFixed(1)}ms`);
});

test('session-start rendering stays fast on 10k memories', async () => {
  const started = performance.now();
  const result = await buildSessionStartContext(db, {
    sessionId: 'perf',
    projectId: 'perf',
    config: DEFAULT_CONFIG,
  });
  const elapsed = performance.now() - started;
  assert.ok(result.context);
  assert.ok(elapsed < 500, `session-start took ${elapsed.toFixed(1)}ms`);
});

test('Latin search stays fast on 10k memories', async () => {
  const started = performance.now();
  const results = await searchMemories(db, { query: 'topic 42', ngramScanLimit: 2000 });
  const elapsed = performance.now() - started;
  assert.ok(results.length > 0);
  assert.ok(elapsed < 500, `Latin search took ${elapsed.toFixed(1)}ms`);
});

test.after(async () => db.close());
