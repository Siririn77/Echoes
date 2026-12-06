import http from 'node:http';
import path from 'node:path';
import { FlagEmbedding } from 'fastembed';

const PORT = Number(process.env.EMBED_PORT) || 18081;
const MODEL = process.env.BENCH_EMBED_MODEL || 'fast-multilingual-e5-large';
const CACHE_DIR = process.env.FASTEMBED_CACHE || path.join(process.cwd(), 'local_cache');
const cache = new Map();

const model = await FlagEmbedding.init({
  model: MODEL,
  cacheDir: CACHE_DIR,
  showDownloadProgress: false,
});

async function embedText(text) {
  const value = String(text ?? '');
  const cached = cache.get(value);
  if (cached) return cached;
  for await (const batch of model.embed([value])) {
    const vector = Array.from(batch[0], Number);
    cache.set(value, vector);
    return vector;
  }
  throw new Error('embed() returned no vector');
}

function json(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/health') {
      json(response, 200, { ok: true, model: MODEL });
      return;
    }
    if (request.method === 'GET' && request.url === '/api/tags') {
      json(response, 200, { models: [{ name: `${MODEL}:latest` }] });
      return;
    }
    if (request.method !== 'POST') {
      json(response, 404, { error: 'not found' });
      return;
    }

    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};

    if (request.url === '/v1/embeddings') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      const data = [];
      for (let index = 0; index < inputs.length; index += 1) {
        data.push({ object: 'embedding', index, embedding: await embedText(inputs[index]) });
      }
      json(response, 200, { object: 'list', model: MODEL, data });
      return;
    }
    if (request.url === '/api/embed') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      const embeddings = [];
      for (const input of inputs) embeddings.push(await embedText(input));
      json(response, 200, { model: MODEL, embeddings });
      return;
    }
    json(response, 404, { error: 'not found' });
  } catch (error) {
    json(response, 500, { error: error.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`local ${MODEL} embeddings on http://127.0.0.1:${PORT}/v1 (cache ${CACHE_DIR})\n`);
});
