import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the best row comes first', () => {
  const rows = [
    { id: 'a', priority: 3 },
    { id: 'b', priority: 9 },
    { id: 'c', priority: 1 },
  ];
  assert.deepEqual(top(rows).map((row) => row.id), ['b', 'a', 'c']);
});
