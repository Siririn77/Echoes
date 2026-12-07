import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A high cap mirrors the bulk-import setting used by the benchmarks: the body
// yields exactly one chunk, spanning the whole memory.
process.env.ECHOES_CHUNK_MAX_CHARS = '100000';

const { openDatabase } = await import('../../lib/db/index.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { embedMemory, chunkText } = await import('../../lib/embeddings.mjs');

const config = {
  embeddings: {
    enabled: true,
    provider: 'openai',
    url: 'http://gateway.test/v1',
    model: 'test-model',
    apiKeyEnv: 'ECHOES_TEST_KEY',
    timeoutMs: 5000,
    minSimilarity: 0.5,
  },
};

async function withDb(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-embed-'));
  process.env.ECHOES_HOME = dir;
  const db = await openDatabase(path.join(dir, 'test.db'));
  try {
    return await run(db);
  } finally {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a single chunk covering the whole body is not embedded twice', async () => {
  const body = 'The cache is warmed at boot and cleared on deploy. '.repeat(20);
  assert.equal(chunkText(body).length, 1, 'the body should produce exactly one chunk under the cap');

  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => ({ data: [{ embedding: [1, 0, 0] }] }) };
  };
  try {
    await withDb(async (db) => {
      const added = await addMemory(db, { projectId: 'p1', scope: 'project', title: 'note', body });
      await embedMemory(db, { id: added.memory.id, title: 'note', body }, config);
      assert.equal(calls, 1, 'one embedding call is enough when the chunk equals the body');
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('a body that really splits still produces several chunks', () => {
  const body = 'The cache is warmed at boot. '.repeat(120);
  assert.ok(chunkText(body, { maxChars: 120 }).length > 1);
});
