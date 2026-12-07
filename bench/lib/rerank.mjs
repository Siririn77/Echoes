// Cross-encoder reranking through an OpenAI-compatible /v1/rerank endpoint.
//
// The fused ranking from search is cheap and noisy; a cross-encoder reads the
// query and the candidate together and is the standard fix for multi-hop and
// open-domain misses. Documents are truncated to keep the request inside the
// provider's window — the head of a session carries the topic, which is what the
// reranker needs to separate a near-miss from the answer.

const MAX_DOC_CHARS = 4000;
const MAX_BATCH = 40;

export async function rerank(query, documents, {
  base = process.env.ECHOES_EMBED_BASE,
  key = process.env.ECHOES_EMBED_KEY,
  model = process.env.ECHOES_RERANK_MODEL || 'cohere/rerank-v3.5',
  timeoutMs = 60000,
} = {}) {
  // Reranking is an optional stage: without an endpoint the caller keeps the
  // fused order instead of failing the whole run.
  if (!base || !key || documents.length === 0) return null;

  const scores = new Array(documents.length).fill(0);
  for (let start = 0; start < documents.length; start += MAX_BATCH) {
    const slice = documents.slice(start, start + MAX_BATCH);
    const body = {
      model,
      query,
      documents: slice.map((text) => String(text).slice(0, MAX_DOC_CHARS)),
      top_n: slice.length,
    };
    let payload = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${base}/rerank`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) { payload = await response.json(); break; }
      if (response.status !== 429 && response.status < 500) return null;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
    if (!payload) return null;
    for (const result of payload.results || []) {
      scores[start + Number(result.index)] = Number(result.relevance_score) || 0;
    }
  }
  return scores;
}
