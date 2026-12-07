import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the best row comes first', () => {
  const rows = [
    { id: 'a', undefined: 3 },
    { id: 'b', undefined: 9 },
    { id: 'c', undefined: 1 },
  ];
  assert.deepEqual(top(rows).map((row) => row.id), ['b', 'a', 'c']);
});
