import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDatabase } from '../../lib/db.mjs';
import { addMemory } from '../../lib/store.mjs';
import { searchMemories } from '../../lib/search.mjs';
import {
  backfillEmbeddings,
  cosineSimilarity,
  embedMemory,
  embedText,
  loadVectors,
  semanticStats,
} from '../../lib/embeddings.mjs';

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => resolve(raw));
  });
}

test('embedText reads Ollama and OpenAI-shaped responses', async () => {
  const ollama = await listen(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[1, 0, 0]] }));
  });
  try {
    const vector = await embedText('hello', {
      enabled: true,
      provider: 'ollama',
      url: ollama.url,
      model: 'test',
    });
    assert.deepEqual(vector, [1, 0, 0]);
  } finally {
    ollama.server.close();
  }

  const openai = await listen(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ embedding: [0, 1, 0] }] }));
  });
  try {
    const vector = await embedText('hello', {
      enabled: true,
      provider: 'openai',
      url: openai.url,
      model: 'test',
    });
    assert.deepEqual(vector, [0, 1, 0]);
  } finally {
    openai.server.close();
  }
});

test('embedText fails open on timeout and malformed responses', async () => {
  const slow = await listen(async (request, response) => {
    await readBody(request);
    await new Promise((resolve) => setTimeout(resolve, 200));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[1, 0, 0]] }));
  });
  try {
    const vector = await embedText('hello', {
      enabled: true,
      provider: 'ollama',
      url: slow.url,
      model: 'test',
      timeoutMs: 30,
    });
    assert.equal(vector, null);
  } finally {
    slow.server.close();
  }

  const broken = await listen(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [['bad']] }));
  });
  try {
    const vector = await embedText('hello', {
      enabled: true,
      provider: 'ollama',
      url: broken.url,
      model: 'test',
    });
    assert.equal(vector, null);
  } finally {
    broken.server.close();
  }
});

test('cosineSimilarity handles normal and degenerate vectors', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
  assert.equal(cosineSimilarity([1], [1, 0]), 0);
});

test('semantic search recalls a paraphrase that lexical search misses', async () => {
  const remote = await listen(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    const text = String(body.input || '').toLowerCase();
    const vector = text.includes('money') || text.includes('billing') ? [1, 0, 0] : [0, 1, 0];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [vector] }));
  });
  const config = {
    enabled: true,
    provider: 'ollama',
    url: remote.url,
    model: 'test',
    minSimilarity: 0.5,
    scanLimit: 100,
  };
  const db = await openDatabase(':memory:');
  try {
    const { memory } = await addMemory(db, {
      body: 'Billing runs through the payments service.',
      title: 'Billing deployment',
      scope: 'global',
      importance: 0.6,
    });
    await addMemory(db, {
      body: 'Search runs on OpenSearch.',
      title: 'Search deployment',
      scope: 'global',
      importance: 0.6,
    });
    assert.ok(await embedMemory(db, memory, config));

    const lexical = await searchMemories(db, { query: 'money', embeddings: false });
    assert.equal(lexical.length, 0);

    const semantic = await searchMemories(db, { query: 'money', embeddings: config });
    assert.ok(semantic.some((entry) => entry.memory.id === memory.id));
  } finally {
    await db.close();
    remote.server.close();
  }
});

test('backfill embeds active memories and reports coverage', async () => {
  const remote = await listen(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[1, 0, 0]] }));
  });
  const db = await openDatabase(':memory:');
  try {
    await addMemory(db, { body: 'First fact.', title: 'First', scope: 'global' });
    await addMemory(db, { body: 'Second fact.', title: 'Second', scope: 'global' });
    const result = await backfillEmbeddings(db, {
      config: { enabled: true, provider: 'ollama', url: remote.url, model: 'test' },
    });
    assert.equal(result.embedded, 2);
    const stats = await semanticStats(db);
    assert.equal(stats.embedded, 2);
    assert.equal(stats.coverage, 1);
  } finally {
    await db.close();
    remote.server.close();
  }
});

test('loadVectors batches large id lists', async () => {
  const db = await openDatabase(':memory:');
  try {
    const now = new Date().toISOString();
    const insertMemory = `INSERT INTO memories(
        id, scope, project_id, session_id, kind, title, body, importance, confidence,
        status, pinned, tags, meta, content_hash, created_at, updated_at, trust,
        suspicious, injected_count, expanded_count
      ) VALUES (?, 'global', NULL, NULL, 'fact', ?, ?, 0.5, 0.8, 'active', 0, '[]', '{}', ?, ?, ?, 'agent', 0, 0, 0)`;
    await db.transaction(async (tx) => {
      for (let index = 0; index < 900; index += 1) {
        const id = `M:${index.toString(16).padStart(12, '0')}`;
        await tx.run(insertMemory, [id, `Fact ${index}`, `Body ${index}`, `h-${index}`, now, now]);
        await tx.run(
          'INSERT INTO embeddings(memory_id, model, dim, vector, content_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [id, 'batch-test', 2, '[1,0]', `h-${index}`, now],
        );
      }
    });
    const ids = Array.from({ length: 900 }, (_, index) => `M:${index.toString(16).padStart(12, '0')}`);
    const vectors = await loadVectors(db, ids, 'batch-test');
    assert.equal(vectors.size, 900);
  } finally {
    await db.close();
  }
});

test('chunkText splits long bodies on sentence boundaries with a one-sentence overlap', async () => {
  const { chunkText, CHUNK_MAX_CHARS } = await import('../../lib/embeddings.mjs');
  const body = 'The service keeps its runbook in the operations repository. '.repeat(60);
  const chunks = chunkText(body);
  assert.ok(chunks.length > 5);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks[chunks.length - 1].end, body.length);
  for (const chunk of chunks) assert.ok(chunk.end - chunk.start <= CHUNK_MAX_CHARS);
  for (let index = 1; index < chunks.length; index += 1) {
    assert.ok(chunks[index].start <= chunks[index - 1].end);
    assert.ok(chunks[index].start > chunks[index - 1].start);
  }
  assert.deepEqual(chunkText('short body'), []);
  const unbroken = chunkText('x'.repeat(900));
  assert.equal(unbroken.length, Math.ceil(900 / CHUNK_MAX_CHARS));
  assert.equal(unbroken[unbroken.length - 1].end, 900);
});

test('embedMemory stores chunk vectors only for long bodies and reuses them on re-embed', async () => {
  const { chunkText, loadChunkVectors } = await import('../../lib/embeddings.mjs');
  const fake = await listen(async (request, response) => {
    await readBody(request);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ embedding: [1, 0, 0] }] }));
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: fake.url, model: 'chunk-test' };
  try {
    const long = await addMemory(db, { body: 'The service keeps its runbook in the operations repository. '.repeat(30), title: 'handbook', scope: 'global' });
    const short = await addMemory(db, { body: 'Short note.', title: 'note', scope: 'global' });
    assert.ok(await embedMemory(db, long.memory, config));
    assert.ok(await embedMemory(db, short.memory, config));
    const expected = chunkText(long.memory.body).length;
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM embedding_chunks WHERE memory_id = ? AND model = 'chunk-test'").get(long.memory.id);
    assert.equal(rows.n, expected);
    const shortRows = await db.prepare("SELECT COUNT(*) AS n FROM embedding_chunks WHERE memory_id = ?").get(short.memory.id);
    assert.equal(shortRows.n, 0);
    assert.equal(await embedMemory(db, long.memory, config), null);
    const again = await db.prepare("SELECT COUNT(*) AS n FROM embedding_chunks WHERE memory_id = ?").get(long.memory.id);
    assert.equal(again.n, expected);
    const chunks = await loadChunkVectors(db, [long.memory.id, short.memory.id], 'chunk-test');
    assert.equal(chunks.get(long.memory.id).length, expected);
    assert.equal(chunks.has(short.memory.id), false);
  } finally {
    await db.close();
    fake.server.close();
  }
});

test('search finds a fact buried in a long body and returns its chunk as the snippet', async () => {
  const filler = 'The service keeps its runbook in the operations repository. Dashboards are owned by the platform team. ';
  const needle = 'The search migration timeout is 40 seconds. ';
  const body = `${filler.repeat(6)}${needle}${filler.repeat(6)}`;
  const fake = await listen(async (request, response) => {
    const payload = JSON.parse(await readBody(request));
    const input = Array.isArray(payload.input) ? payload.input[0] : payload.input;
    const hit = input.includes('40 seconds') || input.includes('What is the search migration timeout');
    const diluted = input.length > 1000;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ embedding: diluted ? [0, 1, 0] : hit ? [1, 0, 0] : [0, 1, 0] }] }));
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: fake.url, model: 'needle-test', minSimilarity: 0.5, scanLimit: 100 };
  try {
    const buried = await addMemory(db, { body, title: 'search operations handbook', scope: 'global' });
    await addMemory(db, { body: 'The search migration timeout was revised last quarter; the current value is recorded in the handbook.', title: 'search migration note', scope: 'global' });
    for (const row of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, row, config);
    }
    const results = await searchMemories(db, { query: 'What is the search migration timeout?', embeddings: config, limit: 3 });
    const top = results.find((entry) => entry.memory.id === buried.memory.id);
    assert.ok(top, 'buried memory is retrieved');
    assert.ok(top.snippet.includes('40 seconds'));
    assert.equal(results[0].memory.id, buried.memory.id);
  } finally {
    await db.close();
    fake.server.close();
  }
});
