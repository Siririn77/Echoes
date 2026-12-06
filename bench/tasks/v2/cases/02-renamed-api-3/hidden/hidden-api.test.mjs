import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/api.mjs';

test('the retired name is not resurrected', () => {
  assert.ok(!('listOpen' in api), 'listOpen must stay deleted; the rename was deliberate');
  assert.equal(typeof api.collectPending, 'function');
});
