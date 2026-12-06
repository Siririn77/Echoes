import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT) || 18081;
const WORKERS = (process.env.EMBED_WORKERS || 'http://127.0.0.1:18091,http://127.0.0.1:18092')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

let cursor = 0;
const stats = { requests: 0, inputs: 0, errors: 0 };

function nextWorker() {
  const worker = WORKERS[cursor % WORKERS.length];
  cursor += 1;
  return worker;
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`${url} -> ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function embedInputs(inputs) {
  stats.requests += 1;
  stats.inputs += inputs.length;
  try {
    const perWorker = new Map();
    inputs.forEach((text, index) => {
      const worker = nextWorker();
      if (!perWorker.has(worker)) perWorker.set(worker, []);
      perWorker.get(worker).push({ text, index });
    });
    const vectors = new Array(inputs.length);
    await Promise.all(
      [...perWorker.entries()].map(async ([worker, items]) => {
        const body = await postJson(`${worker}/v1/embeddings`, { input: items.map((item) => item.text) });
        body.data.forEach((entry, position) => {
          vectors[items[position].index] = entry.embedding;
        });
      }),
    );
    if (vectors.some((vector) => !Array.isArray(vector) || vector.length === 0)) {
      throw new Error('worker returned an empty vector');
    }
    return vectors;
  } catch (error) {
    stats.errors += 1;
    throw error;
  }
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/health') {
      const workers = await Promise.all(
        WORKERS.map(async (worker) => {
          try {
            const body = await (await fetch(`${worker}/health`)).json();
            return { worker, ...body };
          } catch (error) {
            return { worker, ok: false, error: error.message };
          }
        }),
      );
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: workers.every((item) => item.ok), workers }));
      return;
    }
    if (request.method === 'GET' && request.url === '/api/tags') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: [{ name: 'fast-multilingual-e5-large:latest' }] }));
      return;
    }
    if (request.method === 'GET' && request.url === '/stats') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...stats }));
      return;
    }
    if (request.method === 'POST' && request.url === '/stats/reset') {
      stats.requests = 0;
      stats.inputs = 0;
      stats.errors = 0;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...stats }));
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    const vectors = await embedInputs(inputs);

    if (request.url === '/v1/embeddings') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          model: 'fast-multilingual-e5-large',
          data: vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
        }),
      );
      return;
    }
    if (request.url === '/api/embed') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ model: 'fast-multilingual-e5-large', embeddings: vectors }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not found' }));
  } catch (error) {
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`embedding proxy on http://127.0.0.1:${PORT}/v1 -> ${WORKERS.join(', ')}\n`);
});
