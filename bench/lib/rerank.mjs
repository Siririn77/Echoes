// Cross-encoder reranking through an OpenAI-compatible /v1/rerank endpoint.
//
// The fused ranking from search is cheap and noisy; a cross-encoder reads the
// query and the candidate together and is the standard fix for multi-hop and
// open-domain misses. Documents are truncated to keep the request inside the
// provider's window — the head of a session carries the topic, which is what the
// reranker needs to separate a near-miss from the answer.

const MAX_DOC_CHARS = 4000;
const MAX_BATCH = 40;

export function rerankEndpoint(base, style) {
  const trimmed = base.replace(/\/+$/, '');
  if (style !== 'dashscope') return `${trimmed}/rerank`;
  if (/\/api\/v1$/.test(trimmed)) return `${trimmed}/services/rerank/text-rerank/text-rerank`;
  return `${trimmed}/api/v1/services/rerank/text-rerank/text-rerank`;
}

export function rerankBody(style, model, query, documents) {
  if (style === 'dashscope') {
    return { model, input: { query, documents }, parameters: { return_documents: false } };
  }
  return { model, query, documents, top_n: documents.length };
}

export async function rerank(query, documents, {
  base = process.env.ECHOES_RERANK_BASE || process.env.ECHOES_EMBED_BASE,
  key = process.env.ECHOES_RERANK_KEY || process.env.ECHOES_EMBED_KEY,
  model = process.env.ECHOES_RERANK_MODEL || 'cohere/rerank-v3.5',
  style = process.env.ECHOES_RERANK_STYLE || 'openai',
  timeoutMs = 60000,
} = {}) {
  // Reranking is an optional stage: without an endpoint the caller keeps the
  // fused order instead of failing the whole run.
  if (!base || !key || documents.length === 0) return null;

  const url = rerankEndpoint(base, style);
  const scores = new Array(documents.length).fill(0);
  for (let start = 0; start < documents.length; start += MAX_BATCH) {
    const slice = documents.slice(start, start + MAX_BATCH);
    const body = rerankBody(style, model, query, slice.map((text) => String(text).slice(0, MAX_DOC_CHARS)));
    let payload = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) { payload = await response.json(); break; }
      // A billing or auth failure will not heal by retrying.
      if (response.status === 401 || response.status === 402 || response.status === 403) {
        const text = await response.text().catch(() => '');
        console.error(`rerank failed: ${response.status} ${text.slice(0, 200)}`);
        return null;
      }
      if (response.status !== 429 && response.status < 500) return null;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
    if (!payload) return null;
    const results = style === 'dashscope' ? (payload?.output?.results || []) : (payload?.results || []);
    for (const result of results) {
      const index = start + Number(result.index);
      const score = Number(result.relevance_score ?? result.score);
      if (Number.isFinite(index)) scores[index] = Number.isFinite(score) ? score : 0;
    }
  }
  return scores;
}
