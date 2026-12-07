import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories } = await import('../../lib/store.mjs');
const { searchMemories, fuseRanks } = await import('../../lib/search.mjs');
const { expandByGraph } = await import('../../lib/graph-search.mjs');
const { rerankHits, diversify } = await import('../../lib/rerank.mjs');

const db = await openDatabase();
const projectId = 'graphtest001';

async function seed(body, extra = {}) {
  const { memory } = await addMemory(db, { body, kind: 'fact', scope: 'project', projectId, ...extra });
  return memory;
}

test('expands two hops and stops at the limit', async () => {
  const a = await seed('Alpha node.');
  const b = await seed('Beta node.');
  const c = await seed('Gamma node.');
  await linkMemories(db, a.id, b.id, 'relates_to');
  await linkMemories(db, b.id, c.id, 'relates_to');

  const oneHop = await expandByGraph(db, { seeds: [a.id], depth: 1 });
  assert.deepEqual(oneHop.map((entry) => entry.id), [b.id]);

  const twoHops = await expandByGraph(db, { seeds: [a.id], depth: 2 });
  assert.deepEqual(
    twoHops.sort((left, right) => left.hop - right.hop).map((entry) => [entry.id, entry.hop]),
    [[b.id, 1], [c.id, 2]],
  );

  const capped = await expandByGraph(db, { seeds: [a.id], depth: 2, limit: 1 });
  assert.equal(capped.length, 1);
});

test('graph search finds a memory the lexical arm cannot reach', async () => {
  // Пять однотипных заметок забивают верхушку лексики: сосед по ссылке
  // не попадает в неё вовсе, и без обхода его не видно ни при каком k.
  for (let index = 0; index < 5; index += 1) {
    await seed(`Kubernetes rollout policy note ${index} lives in the platform handbook.`);
  }
  const hub = await seed('Kubernetes rollout policy lives in the platform handbook.');
  const far = await seed('The rollback window is fifteen minutes.');
  await linkMemories(db, hub.id, far.id, 'relates_to');

  const withGraph = await searchMemories(db, { query: 'kubernetes rollout policy', projectId, limit: 3, graphSearch: true });
  const withoutGraph = await searchMemories(db, { query: 'kubernetes rollout policy', projectId, limit: 3, graphSearch: false });

  assert.ok(withGraph.some((hit) => hit.memory.id === far.id), 'the neighbour must be reachable through the graph');
  assert.ok(!withoutGraph.some((hit) => hit.memory.id === far.id), 'without the graph arm the neighbour is out of reach');
});

test('fusion weights change who wins a tie', async () => {
  const lists = [
    { name: 'lexical', entries: [{ id: 'a', score: 1 }], weight: 1 },
    { name: 'semantic', entries: [{ id: 'b', score: 1 }], weight: 1 },
  ];
  const even = fuseRanks(lists);
  assert.equal(even.get('a').relevance, even.get('b').relevance);

  const semanticHeavy = fuseRanks([
    lists[0],
    { ...lists[1], weight: 3 },
  ]);
  assert.ok(semanticHeavy.get('b').relevance > semanticHeavy.get('a').relevance);

  const muted = fuseRanks([
    lists[0],
    { ...lists[1], weight: 0 },
  ]);
  assert.equal(muted.get('a').relevance, 1);
  assert.equal(muted.get('b'), undefined, 'a zero weight removes the list entirely');
});

test('rerank none keeps order, llm reorders, http reads scores', async () => {
  const items = [
    { id: 'x', title: 'first', body: 'alpha' },
    { id: 'y', title: 'second', body: 'beta' },
    { id: 'z', title: 'third', body: 'gamma' },
  ];

  const untouched = await rerankHits(items, { query: 'q', provider: 'none' });
  assert.deepEqual(untouched.map((item) => item.id), ['x', 'y', 'z']);

  const llm = await rerankHits(items, {
    query: 'q',
    provider: 'llm',
    chat: async () => JSON.stringify({ order: ['z', 'x'] }),
  });
  assert.deepEqual(llm.map((item) => item.id), ['z', 'x', 'y'], 'ids the model omitted keep their original order at the end');

  const http = await rerankHits(items, {
    query: 'q',
    provider: 'http',
    url: 'http://rerank.test/v1/rerank',
    model: 'cross',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ results: [{ index: 2, relevance_score: 0.9 }, { index: 0, relevance_score: 0.4 }] }),
    }),
  });
  assert.deepEqual(http.map((item) => item.id), ['z', 'x', 'y']);
});

test('diversify pulls a near-duplicate behind a distinct hit', async () => {
  const items = [
    { id: 'a', title: 'Deploy uses Docker', body: 'deploy uses docker compose every day' },
    { id: 'b', title: 'Deploy uses Docker', body: 'deploy uses docker compose every day' },
    { id: 'c', title: 'Rollback window', body: 'the rollback window is fifteen minutes' },
  ];
  const picked = diversify(items, { lambda: 0.5, limit: 2 });
  assert.deepEqual(picked.map((item) => item.id), ['a', 'c']);
});
