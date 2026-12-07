import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../src/collect.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('reads happen one at a time, in order', async () => {
  const log = [];
  const read = async (id) => {
    log.push(`start:${id}`);
    await sleep(5);
    log.push(`end:${id}`);
    return id;
  };
  const result = await collect(['a', 'b', 'c'], read);
  assert.deepEqual(result, ['a', 'b', 'c']);
  assert.deepEqual(log, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
});
