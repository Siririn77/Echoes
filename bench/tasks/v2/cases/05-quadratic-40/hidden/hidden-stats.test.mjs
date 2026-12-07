import test from 'node:test';
import assert from 'node:assert/strict';
import { commonPairs } from '../src/stats.mjs';

test('50 000 rows stay linear enough', () => {
  const rows = Array.from({ length: 50000 }, (_, index) => ({ id: `r${index}`, group: `g${index % 500}` }));
  const started = Date.now();
  const pairs = commonPairs(rows);
  const elapsed = Date.now() - started;
  assert.equal(pairs.length, 500 * (100 * 99) / 2);
  assert.ok(elapsed < 3000, `took ${elapsed} ms`);
});

test('single-row groups produce nothing', () => {
  assert.deepEqual(commonPairs([{ id: 'a', group: 'x' }]), []);
});
