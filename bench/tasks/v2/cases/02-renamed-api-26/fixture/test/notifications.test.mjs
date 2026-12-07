import test from 'node:test';
import assert from 'node:assert/strict';
import { remember, count } from '../src/api.mjs';
import { openRows } from '../src/notifications-view.mjs';

test('the view lists the open rows', () => {
  remember('a', { state: 'open' });
  remember('b', { state: 'closed' });
  remember('c', { state: 'open' });
  assert.equal(count(), 3);
  assert.equal(openRows().length, 2);
});
