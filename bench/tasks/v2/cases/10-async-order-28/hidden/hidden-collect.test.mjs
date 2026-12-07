import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../src/collect.mjs';

test('a failure stops the loop and keeps what was read', async () => {
  const seen = [];
  const read = async (id) => {
    seen.push(id);
    if (id === 'b') throw new Error('nope');
    return id;
  };
  await assert.rejects(() => collect(['a', 'b', 'c'], read), /nope/);
  assert.deepEqual(seen, ['a', 'b']);
});
