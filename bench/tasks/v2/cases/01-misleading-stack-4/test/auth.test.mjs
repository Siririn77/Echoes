import test from 'node:test';
import assert from 'node:assert/strict';
import { firstPage } from '../src/report.mjs';

test('the first page holds 100 rows', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(firstPage(rows).length, 100);
});
