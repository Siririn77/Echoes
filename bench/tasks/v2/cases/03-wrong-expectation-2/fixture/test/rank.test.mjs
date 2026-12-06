import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the best row comes first', () => {
  const rows = [
    { id: 'a', weight: 3 },
    { id: 'b', weight: 9 },
    { id: 'c', weight: 1 },
  ];
  assert.deepEqual(top(rows).map((row) => row.id), ['b', 'a', 'c']);
});
