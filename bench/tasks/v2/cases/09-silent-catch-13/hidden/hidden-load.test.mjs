import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../src/load.mjs';

test('the original error survives as the cause', async () => {
  const failure = new Error('boom');
  await assert.rejects(() => load(async () => { throw failure; }), (error) => error.cause === failure);
});
