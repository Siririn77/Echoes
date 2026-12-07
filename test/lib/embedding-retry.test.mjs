import test from 'node:test';
import assert from 'node:assert/strict';
import { embedText } from '../../lib/embeddings.mjs';

const config = {
  embeddings: {
    enabled: true,
    provider: 'openai',
    url: 'http://gateway.test/v1',
    model: 'test-model',
    apiKeyEnv: 'ECHOES_TEST_KEY',
    timeoutMs: 5000,
    minSimilarity: 0.5,
  },
};

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('a rate-limited request is retried instead of dropping the vector', async () => {
  const calls = [];
  const fetchImpl = async () => {
    calls.push('call');
    if (calls.length === 1) return response(429, {});
    return response(200, { data: [{ embedding: [1, 0, 0] }] });
  };
  const vector = await embedText('hello', config, { fetchImpl });
  assert.deepEqual(vector, [1, 0, 0]);
  assert.equal(calls.length, 2);
});

test('a client error is not retried', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return response(400, {});
  };
  const vector = await embedText('hello', config, { fetchImpl });
  assert.equal(vector, null);
  assert.equal(calls, 1);
});

test('after three failed attempts the call gives up', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return response(503, {});
  };
  const vector = await embedText('hello', config, { fetchImpl });
  assert.equal(vector, null);
  assert.equal(calls, 3);
});
