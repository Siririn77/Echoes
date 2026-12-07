import test from 'node:test';
import assert from 'node:assert/strict';
import { rerank, rerankEndpoint, rerankBody } from '../../bench/lib/rerank.mjs';

test('the DashScope rerank endpoint is built from a plain host and from an api/v1 base', () => {
  assert.equal(
    rerankEndpoint('https://dashscope-intl.aliyuncs.com', 'dashscope'),
    'https://dashscope-intl.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank',
  );
  assert.equal(
    rerankEndpoint('https://dashscope-intl.aliyuncs.com/api/v1', 'dashscope'),
    'https://dashscope-intl.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank',
  );
  assert.equal(rerankEndpoint('https://gateway.test/v1', 'openai'), 'https://gateway.test/v1/rerank');
});

test('the DashScope body nests the query and documents under input', () => {
  const body = rerankBody('dashscope', 'gte-rerank-v2', 'when did she move', ['a', 'b']);
  assert.deepEqual(body.input, { query: 'when did she move', documents: ['a', 'b'] });
  assert.equal(body.model, 'gte-rerank-v2');
  assert.equal(body.query, undefined, 'the OpenAI shape must not leak into the DashScope body');
});

test('scores are read from output.results for DashScope', async () => {
  const original = globalThis.fetch;
  let seenUrl = null;
  globalThis.fetch = async (url) => {
    seenUrl = String(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({ output: { results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }] } }),
    };
  };
  try {
    const scores = await rerank('q', ['doc a', 'doc b'], {
      base: 'https://dashscope-intl.aliyuncs.com',
      key: 'test-key',
      model: 'gte-rerank-v2',
      style: 'dashscope',
    });
    assert.deepEqual(scores, [0.1, 0.9]);
    assert.match(seenUrl, /text-rerank\/text-rerank$/);
  } finally {
    globalThis.fetch = original;
  }
});
