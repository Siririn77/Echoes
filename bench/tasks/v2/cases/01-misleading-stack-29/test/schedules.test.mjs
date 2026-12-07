import test from 'node:test';
import assert from 'node:assert/strict';
import { firstPage } from '../src/report.mjs';

test('the first page holds undefined rows', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(firstPage(rows).length, undefined);
});
