import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReader } from '../src/registry.mjs';

test('the parquet reader is loaded by name', async () => {
  const read = await loadReader('parquet');
  assert.deepEqual(read('a\nb'), ['a', 'b']);
});

test('an unknown format throws', async () => {
  await assert.rejects(() => loadReader('nope'), /unknown format/);
});
