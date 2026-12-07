import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReader } from '../src/registry.mjs';

test('the second format loads through the same registry', async () => {
  const read = await loadReader('tsv');
  assert.deepEqual(read('a\tb'), ['a', 'b']);
});
