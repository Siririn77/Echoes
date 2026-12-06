import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from '../src/settings.mjs';

test('an empty variable does not override the file', () => {
  assert.equal(settings({ QUEUE_DEPTH: '' }).limit, 4);
});

test('the legacy name still works', () => {
  assert.equal(settings({ LIMIT: '7' }).limit, 7);
});
