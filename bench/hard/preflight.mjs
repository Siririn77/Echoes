const TIMEOUT_MS = 15000;

function healthUrl(base) {
  const trimmed = base.replace(/\/+$/, '');
  if (trimmed.endsWith('/v1')) return `${trimmed.slice(0, -3)}/health`;
  return `${trimmed}/health`;
}

export async function preflightEmbeddings({ base, model, dim = 1024, fetchImpl = globalThis.fetch } = {}) {
  if (!base || !model) throw new Error('preflight: embedding base and model are required');
  let health;
  try {
    health = await fetchImpl(healthUrl(base), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`preflight: embedding server is unreachable at ${base}: ${error.message}`);
  }
  if (!health.ok) throw new Error(`preflight: embedding health returned ${health.status} at ${base}`);
  const healthBody = await health.json().catch(() => ({}));
  if (healthBody.ok === false) throw new Error('preflight: embedding health is not ok');

  const response = await fetchImpl(`${base.replace(/\/+$/, '')}/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: 'echoes hard benchmark preflight' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`preflight: embedding request returned ${response.status}`);
  const payload = await response.json();
  const vector = payload?.data?.[0]?.embedding;
  if (!Array.isArray(vector)) throw new Error('preflight: embedding response has no vector');
  if (vector.length !== dim) throw new Error(`preflight: expected ${dim}-dim vector, got ${vector.length}`);
  process.stderr.write(`[preflight] health ok, model ${model}, dim ${vector.length}\n`);
  return { dim: vector.length, model };
}

export { healthUrl };
