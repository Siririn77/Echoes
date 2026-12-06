import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT) || 18100;
const UPSTREAM = process.env.LLM_UPSTREAM || 'https://ollama.com';
const stats = { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0, totalMs: 0 };

const server = http.createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/stats') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(stats));
    return;
  }
  if (request.method === 'POST' && request.url === '/stats/reset') {
    for (const key of Object.keys(stats)) stats[key] = 0;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(stats));
    return;
  }
  if (request.method !== 'POST') {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not found' }));
    return;
  }

  let raw = '';
  for await (const chunk of request) raw += chunk;
  const started = Date.now();
  try {
    const upstream = await fetch(`${UPSTREAM}${request.url}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: request.headers.authorization || '',
      },
      body: raw,
    });
    const body = await upstream.text();
    stats.calls += 1;
    stats.totalMs += Date.now() - started;
    try {
      const parsed = JSON.parse(body);
      stats.promptTokens += parsed.usage?.prompt_tokens || 0;
      stats.completionTokens += parsed.usage?.completion_tokens || 0;
    } catch {
      // usage is optional
    }
    response.writeHead(upstream.status, { 'content-type': 'application/json' });
    response.end(body);
  } catch (error) {
    stats.errors += 1;
    response.writeHead(502, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`llm proxy on http://127.0.0.1:${PORT} -> ${UPSTREAM}\n`);
});
