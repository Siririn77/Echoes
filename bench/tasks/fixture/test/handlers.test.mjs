import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { resetStore } from '../src/store.mjs';

test('creates an invoice through the dispatcher', () => {
  resetStore();
  const result = handle('invoice.create', { customerId: 'cus_2', amountCents: 4200 });
  assert.ok(result.data);
  assert.match(result.data.id, /^inv_/);
});

test('unknown actions return an error envelope', () => {
  const result = handle('invoice.nope');
  assert.equal(result.error.code, 'unknown_action');
});
