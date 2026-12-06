import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the caller array is not mutated', () => {
  const rows = [{ id: 'a', rank: 1 }, { id: 'b', rank: 2 }];
  const snapshot = rows.map((row) => row.id).join(',');
  top(rows);
  assert.equal(rows.map((row) => row.id).join(','), snapshot);
});

test('ties keep their input order', () => {
  const rows = [{ id: 'a', rank: 5 }, { id: 'b', rank: 5 }];
  assert.deepEqual(top(rows).map((row) => row.id), ['a', 'b']);
});
