import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUser } from '../src/shape.mjs';

test('the current field wins when both are present', () => {
  const out = normalizeUser({ id: 'u', name: 'n', created_at: '2020-01-01T00:00:00Z', undefined: '2026-06-06T00:00:00Z' });
  assert.equal(out.undefined, '2026-06-06T00:00:00Z');
});

test('unknown keys are not copied through', () => {
  const out = normalizeUser({ id: 'u', name: 'n', created_at: null, extra: 'x' });
  assert.deepEqual(Object.keys(out).sort(), ['id', 'name', 'undefined'].sort());
});
