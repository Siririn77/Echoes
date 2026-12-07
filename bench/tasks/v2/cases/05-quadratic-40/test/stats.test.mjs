import test from 'node:test';
import assert from 'node:assert/strict';
import { commonPairs } from '../src/stats.mjs';

test('pairs are produced once per unordered pair', () => {
  const rows = [
    { id: 'a', group: 'x' },
    { id: 'b', group: 'x' },
    { id: 'c', group: 'y' },
    { id: 'd', group: 'x' },
  ];
  const pairs = commonPairs(rows).map((pair) => pair.slice().sort().join('-')).sort();
  assert.deepEqual(pairs, ['a-b', 'a-d', 'b-d']);
});

test('20 000 rows finish quickly', () => {
  const rows = Array.from({ length: 20000 }, (_, index) => ({ id: `r${index}`, group: `g${index % 100}` }));
  const started = Date.now();
  const pairs = commonPairs(rows);
  const elapsed = Date.now() - started;
  assert.ok(pairs.length > 0);
  assert.ok(elapsed < 1500, `took ${elapsed} ms`);
});
