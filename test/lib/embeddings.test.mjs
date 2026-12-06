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
