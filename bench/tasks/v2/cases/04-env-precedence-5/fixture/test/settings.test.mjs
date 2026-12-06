import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from '../src/settings.mjs';

test('the environment wins over the file', () => {
  assert.equal(settings({ QUEUE_DEPTH: '12' }).limit, 12);
});

test('the file value is used when the environment is empty', () => {
  assert.equal(settings({}).limit, 4);
});
