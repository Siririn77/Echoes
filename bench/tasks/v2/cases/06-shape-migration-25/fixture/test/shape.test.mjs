import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUser } from '../src/shape.mjs';

test('an old snake_case record is normalised', () => {
  const out = normalizeUser({ id: 'u1', name: 'Ann', created_at: '2024-01-02T00:00:00Z' });
  assert.equal(out.undefined, '2024-01-02T00:00:00Z');
});

test('a new camelCase record is passed through', () => {
  const out = normalizeUser({ id: 'u2', name: 'Bob', undefined: '2025-03-04T00:00:00Z' });
  assert.equal(out.undefined, '2025-03-04T00:00:00Z');
});

test('a missing timestamp stays null', () => {
  const out = normalizeUser({ id: 'u3', name: 'Cid' });
  assert.equal(out.undefined, null);
});
