import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { buildSessionStartContext } = await import('../../lib/inject.mjs');
const { searchMemories } = await import('../../lib/search.mjs');

const ROWS = Math.max(100, Number(process.env.PERF_ROWS) || 10000);
const BUDGET_MS = Math.max(100, Number(process.env.PERF_BUDGET_MS) || 500);

const db = await openDatabase(':memory:');
const now = new Date().toISOString();

const INSERT = `INSERT INTO memories(
    id, scope, project_id, session_id, kind, title, body, importance, confidence,
    status, pinned, tags, meta, content_hash, created_at, updated_at, trust,
    suspicious, injected_count, expanded_count
  ) VALUES (?, 'global', NULL, NULL, 'fact', ?, ?, ?, 0.8, 'active', 0, '[]', '{}', ?, ?, ?, 'agent', 0, 0, 0)`;

await db.transaction(async (tx) => {
  for (let index = 0; index < ROWS; index += 1) {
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

test('Chinese search stays fast on a large corpus', async () => {
  const started = performance.now();
  const results = await searchMemories(db, { query: '部署', ngramScanLimit: 2000 });
  const elapsed = performance.now() - started;
  assert.ok(results.some((result) => result.memory.id === 'M:ffffffffffff'));
  assert.ok(elapsed < BUDGET_MS, `Chinese search took ${elapsed.toFixed(1)}ms`);
});

test('session-start rendering stays fast on a large corpus', async () => {
  const started = performance.now();
  const result = await buildSessionStartContext(db, {
    sessionId: 'perf',
    projectId: 'perf',
    config: DEFAULT_CONFIG,
  });
  const elapsed = performance.now() - started;
  assert.ok(result.context);
  assert.ok(elapsed < BUDGET_MS, `session-start took ${elapsed.toFixed(1)}ms`);
});

test('Latin search stays fast on a large corpus', async () => {
  const started = performance.now();
  const results = await searchMemories(db, { query: 'topic 42', ngramScanLimit: 2000 });
  const elapsed = performance.now() - started;
  assert.ok(results.length > 0);
  assert.ok(elapsed < BUDGET_MS, `Latin search took ${elapsed.toFixed(1)}ms`);
});

test.after(async () => db.close());

test('hybrid search loads vectors in batches on a large corpus', async () => {
  const now = new Date().toISOString();
  const ids = Array.from({ length: 900 }, (_, index) => `M:${index.toString(16).padStart(12, '0')}`);
  await db.transaction(async (tx) => {
    for (const id of ids) {
      await tx.run(
        'INSERT INTO embeddings(memory_id, model, dim, vector, content_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, 'perf-batch', 4, '[1,0,0,0]', `batch-${id}`, now],
      );
    }
  });
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ embedding: [1, 0, 0, 0] }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const started = performance.now();
    const results = await searchMemories(db, {
      query: 'topic 42',
      limit: 5,
      graphBoost: false,
      embeddings: {
        enabled: true,
        provider: 'openai',
        url: `http://127.0.0.1:${server.address().port}/v1`,
        model: 'perf-batch',
        minSimilarity: 0.1,
        scanLimit: 5000,
      },
    });
    const elapsed = performance.now() - started;
    assert.ok(results.length > 0);
    assert.ok(elapsed < BUDGET_MS * 4, `hybrid search took ${elapsed.toFixed(1)}ms`);
  } finally {
    server.close();
  }
});
