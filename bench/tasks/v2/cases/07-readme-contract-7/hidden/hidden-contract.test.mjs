import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.mjs';

test('no extra keys leak into the response', () => {
  const out = handle({ order_id: 'o-1', total_cents: 100 });
  assert.deepEqual(Object.keys(out).sort(), ['ok', 'order_id', 'total_cents']);
});

test('a null total stays null', () => {
  const out = handle({ order_id: 'o-2', total_cents: null });
  assert.equal(out.total_cents, null);
});
