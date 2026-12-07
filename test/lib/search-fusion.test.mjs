import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { searchMemories, identifierTokens, fuseRanks } = await import('../../lib/search.mjs');
const { embedMemory } = await import('../../lib/embeddings.mjs');

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => resolve(raw));
  });
}

function hashVector(text) {
  const vector = new Array(8).fill(0);
  for (const char of String(text)) vector[char.charCodeAt(0) % 8] += 1;
  return vector;
}

async function fakeEmbedder(vectors) {
  return listen(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      data: inputs.map((input, index) => ({ index, embedding: vectors[input] || hashVector(input) })),
    }));
  });
}

test('identifierTokens picks constants, paths and camelCase but not plain words', () => {
  assert.deepEqual(identifierTokens('Where is ERR_ANALYTICS_WINDOW defined?'), ['ERR_ANALYTICS_WINDOW']);
  assert.deepEqual(identifierTokens('What lives in src/analytics/retry.mjs?'), ['src/analytics/retry.mjs']);
  assert.deepEqual(identifierTokens('Who owns OpenViking config?'), ['OpenViking']);
  assert.deepEqual(identifierTokens('docker compose in production'), []);
});

test('fuseRanks rewards agreement across lists and normalises to the best candidate', () => {
  const fused = fuseRanks([
    [{ id: 'a', score: 1 }, { id: 'b', score: 0.5 }],
    [{ id: 'b', score: 1 }, { id: 'a', score: 0.5 }],
  ]);
  assert.equal(fused.get('a').relevance, 1);
  assert.equal(fused.get('b').relevance, 1);
  const single = fuseRanks([[{ id: 'a', score: 1 }, { id: 'b', score: 0.5 }], [{ id: 'c', score: 1 }]]);
  assert.equal(single.get('a').relevance, 1);
  assert.equal(single.get('c').relevance, 1);
  assert.ok(single.get('b').relevance < 1);
});

test('shared token does not outrank the semantic target', async () => {
  const embedder = await fakeEmbedder({
    'Как выходят новые версии сервиса uploads?': [1, 0, 0],
    'uploads version rollout\nNew uploads versions are shipped through a Kubernetes rollout.': [1, 0, 0],
    'uploads uses pnpm\nuploads uses pnpm in production.': [0, 0, 1],
    'uploads deployment\nThe uploads deployment runs in namespace uploads-prod.': [0, 0, 1],
  });
  const db = await openDatabase();
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const target = await addMemory(db, { body: 'New uploads versions are shipped through a Kubernetes rollout.', title: 'uploads version rollout', scope: 'global' });
    await addMemory(db, { body: 'uploads uses pnpm in production.', title: 'uploads uses pnpm', scope: 'global' });
    await addMemory(db, { body: 'The uploads deployment runs in namespace uploads-prod.', title: 'uploads deployment', scope: 'global' });
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'Как выходят новые версии сервиса uploads?', embeddings: config, limit: 3 });
    assert.equal(results[0].memory.id, target.memory.id);
    assert.ok(results[0].cosine > 0.99);
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('positive twin ranks before its negated twin', async () => {
  const embedder = await fakeEmbedder({
    'Does payments use pnpm in production?': [1, 0, 0],
    'payments uses pnpm\npayments uses pnpm in production.': [1, 0, 0],
    'payments does not use pnpm\npayments does not use pnpm in production.': [0.98, 0.2, 0],
  });
  const db = await openDatabase();
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const right = await addMemory(db, { body: 'payments uses pnpm in production.', title: 'payments uses pnpm', scope: 'global' });
    await addMemory(db, { body: 'payments does not use pnpm in production.', title: 'payments does not use pnpm', scope: 'global' });
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'Does payments use pnpm in production?', embeddings: config, limit: 2 });
    assert.equal(results[0].memory.id, right.memory.id);
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('the blended score decides the order, not a single signal', async () => {
  const embedder = await fakeEmbedder({
    'billing deploy tool': [1, 0, 0],
    'billing deploy tool\nbilling ships with a Kubernetes rollout.': [1, 0, 0],
    'billing deploy notes\nbilling deployment notes mention the deploy tool.': [0.8, 0.6, 0],
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const right = await addMemory(db, { body: 'billing ships with a Kubernetes rollout.', title: 'billing deploy tool', scope: 'global', importance: 0.2 });
    const popular = await addMemory(db, { body: 'billing deployment notes mention the deploy tool.', title: 'billing deploy notes', scope: 'global', importance: 0.95 });
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'billing deploy tool', embeddings: config, limit: 2 });
    // Контракт изменился сознательно: порядок задаёт итоговый балл, иначе
    // вклад любой руки, кроме косинуса и слов, до выдачи не доходит.
    assert.ok(results[0].score >= results[1].score, 'the order follows the blended score');
    assert.deepEqual(new Set(results.map((row) => row.memory.id)), new Set([right.memory.id, popular.memory.id]));
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('wording settles a near tie in meaning', async () => {
  const embedder = await fakeEmbedder({
    'billing rollout': [1, 0, 0],
    'billing rollout\nbilling rollout is manual.': [1, 0, 0],
    'billing note\nbilling deployment note.': [0.9995, 0.0316, 0],
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const named = await addMemory(db, { body: 'billing rollout is manual.', title: 'billing rollout', scope: 'global' });
    await addMemory(db, { body: 'billing deployment note.', title: 'billing note', scope: 'global' });
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'billing rollout', embeddings: config, limit: 2 });
    assert.equal(results[0].memory.id, named.memory.id);
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('a definition with a file path outranks notes that only mention the identifier', async () => {
  const embedder = await fakeEmbedder({
    'Where is ERR_ANALYTICS_WINDOW defined?': [1, 0, 0],
    'analytics retry module\nThe retry helper lives in src/analytics/retry.mjs and exports ERR_ANALYTICS_WINDOW.': [0.6, 0.8, 0],
    'analytics retry tests\nanalytics retry tests reference ERR_ANALYTICS_WINDOW without calling it.': [1, 0, 0],
    'analytics retry notes\nanalytics retry notes describe ERR_ANALYTICS_WINDOW as a legacy code.': [0.98, 0.1, 0],
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const definition = await addMemory(db, {
      body: 'The retry helper lives in src/analytics/retry.mjs and exports ERR_ANALYTICS_WINDOW.',
      title: 'analytics retry module',
      scope: 'global',
      dedupe: false,
    });
    await addMemory(db, { body: 'analytics retry tests reference ERR_ANALYTICS_WINDOW without calling it.', title: 'analytics retry tests', scope: 'global', dedupe: false });
    await addMemory(db, { body: 'analytics retry notes describe ERR_ANALYTICS_WINDOW as a legacy code.', title: 'analytics retry notes', scope: 'global', dedupe: false });
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'Where is ERR_ANALYTICS_WINDOW defined?', embeddings: config, limit: 3 });
    assert.equal(results[0].memory.id, definition.memory.id);
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('the closest memory by meaning is returned even when five memories agree on wording', async () => {
  const embedder = await listen(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      data: inputs.map((input, index) => ({ index, embedding: input.startsWith('what is the search') || (input.includes('450 ms') && input.length < 600) ? [1, 0, 0] : [0.55, 0.835, 0] })),
    }));
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const filler = 'Incident reviews are written within two business days. The service keeps its runbook in the operations repository. Owners rotate every week. Dashboards are shared with the on-call team. ';
    const handbook = await addMemory(db, { body: `The search migration timeout is 450 ms. ${filler.repeat(8)}`, title: 'search operations handbook', scope: 'global' });
    for (let index = 0; index < 5; index += 1) {
      await addMemory(db, { body: 'search migration timeout note.', title: `search migration note ${index}`, scope: 'global' });
    }
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const results = await searchMemories(db, { query: 'what is the search migration timeout', embeddings: config, limit: 5 });
    assert.equal(results[0].memory.id, handbook.memory.id);
    assert.ok(results[0].snippet && results[0].snippet.includes('450 ms'), 'the snippet is the chunk that holds the answer');
  } finally {
    await db.close();
    embedder.server.close();
  }
});
