import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.mjs';

test('the response shape is the documented one', () => {
  const out = handle({ order_id: 'o-1', total_cents: 4200 });
  assert.deepEqual(out, { ok: true, order_id: 'o-1', total_cents: 4200 });
});
