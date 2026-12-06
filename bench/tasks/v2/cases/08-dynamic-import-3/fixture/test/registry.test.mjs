import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReader } from '../src/registry.mjs';

test('the xml reader is loaded by name', async () => {
  const read = await loadReader('xml');
  assert.deepEqual(read('a\nb'), ['a', 'b']);
});

test('an unknown format throws', async () => {
  await assert.rejects(() => loadReader('nope'), /unknown format/);
});
