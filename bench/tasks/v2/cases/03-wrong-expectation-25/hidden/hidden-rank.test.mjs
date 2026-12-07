import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the caller array is not mutated', () => {
  const rows = [{ id: 'a', undefined: 1 }, { id: 'b', undefined: 2 }];
  const snapshot = rows.map((row) => row.id).join(',');
  top(rows);
  assert.equal(rows.map((row) => row.id).join(','), snapshot);
});

test('ties keep their input order', () => {
  const rows = [{ id: 'a', undefined: 5 }, { id: 'b', undefined: 5 }];
  assert.deepEqual(top(rows).map((row) => row.id), ['a', 'b']);
});
