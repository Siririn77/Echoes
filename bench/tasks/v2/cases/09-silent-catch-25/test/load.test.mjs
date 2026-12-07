import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../src/load.mjs';

test('a successful read returns the value', async () => {
  assert.equal(await load(async () => 42), 42);
});

test('an upstream failure is not swallowed', async () => {
  const failure = Object.assign(new Error('source is down'), { code: 'E_DEPENDENCY' });
  await assert.rejects(() => load(async () => { throw failure; }), /source is down/);
});
