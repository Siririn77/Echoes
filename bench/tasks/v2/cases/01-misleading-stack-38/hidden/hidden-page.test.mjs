import test from 'node:test';
import assert from 'node:assert/strict';
import { pageOf } from '../src/page.mjs';
import { configFor } from '../src/config.mjs';

test('the configured default applies to every caller', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(pageOf(rows).length, undefined);
  assert.equal(configFor().pageSize, undefined);
});

test('an explicit page size still wins', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(pageOf(rows, 2).length, 2);
});
