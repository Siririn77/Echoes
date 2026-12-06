import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../lib/db.mjs';
import { buildCorpus } from '../../bench/scenarios.mjs';
import { runBench, formatMarkdown } from '../../bench/run.mjs';

test('the benchmark corpus is deterministic', () => {
  const first = buildCorpus();
  const second = buildCorpus();
  assert.deepEqual(first, second);
  assert.equal(first.memories.length, 84);
  assert.equal(first.queries.length, 72);
});

test('lexical retrieval beats the no-memory baseline', async () => {
  const db = await openDatabase(':memory:');
  try {
    const report = await runBench({ db });
    assert.equal(report.corpus.memories, 84);
    assert.equal(report.corpus.queries, 72);
    assert.equal(report.modes.none.recallAt5, 0);
    assert.ok(report.modes.lexical.recallAt5 > 0.8);
    assert.ok(report.modes.lexical.mrr > 0.5);
    assert.ok(report.tokens.estimatedTokens > 0);
    assert.match(formatMarkdown(report), /recall@5/);
  } finally {
    await db.close();
  }
});
