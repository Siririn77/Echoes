import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the best row comes first', () => {
  const rows = [
    { id: 'a', rating: 3 },
    { id: 'b', rating: 9 },
    { id: 'c', rating: 1 },
  ];
  assert.deepEqual(top(rows).map((row) => row.id), ['b', 'a', 'c']);
});
