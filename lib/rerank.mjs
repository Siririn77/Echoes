/**
 * Переранжирование верхушки: отдельный слой, который ничего не ищет,
 * а только меняет порядок уже найденного.
 * Провайдер `none` возвращает вход без изменений — это значение по умолчанию.
 */
export async function rerankHits(items, {
  query,
  provider = 'none',
  chat,
  url = null,
  model = null,
  apiKeyEnv = null,
  timeoutMs = 15000,
  limit = 50,
  idOf = defaultId,
  textOf = defaultText,
  fetchImpl = globalThis.fetch,
} = {}) {
  const head = items.slice(0, limit);
  const tail = items.slice(limit);
  if (provider === 'none' || head.length <= 1) return items;

  const order = provider === 'llm'
    ? await orderByLlm(head, { query, chat, idOf, textOf })
    : provider === 'http'
      ? await orderByHttp(head, { query, url, model, apiKeyEnv, timeoutMs, fetchImpl, idOf, textOf })
      : (() => { throw new Error(`unknown rerank provider: ${provider}`); })();

  return [...applyOrder(head, order, idOf), ...tail];
}

/**
 * Отбор с разнообразием: следующий результат берётся не только за релевантность,
 * но и за непохожесть на уже выбранные — иначе пять копий одной реплики съедают контекст.
 */
export function diversify(items, { lambda = 0.7, limit = items.length, textOf = defaultText } = {}) {
  const rank = new Map(items.map((item, index) => [item, index]));
  const span = Math.max(1, items.length - 1);
  const pool = [...items];
  const picked = [];
  while (pool.length > 0 && picked.length < limit) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    for (let index = 0; index < pool.length; index += 1) {
      const item = pool[index];
      const relevance = 1 - (rank.get(item) ?? 0) / span;
      const overlap = picked.length === 0
        ? 0
        : Math.max(...picked.map((chosen) => jaccard(textOf(item), textOf(chosen))));
      const value = lambda * relevance - (1 - lambda) * overlap;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = index;
      }
    }
    picked.push(pool.splice(bestIndex, 1)[0]);
  }
  return picked;
}

async function orderByLlm(items, { query, chat, idOf, textOf }) {
  if (typeof chat !== 'function') throw new Error('llm rerank requires a chat function');
  const rows = items
    .map((item) => `- id=${idOf(item)} | ${oneLine(textOf(item)).slice(0, 400)}`)
    .join('\n');
  const answer = await chat([
    'Rank the passages below by how well they answer the query.',
    'Return JSON only: {"order":["<id>", ...]} with every id, most relevant first.',
    '',
    `Query: ${query}`,
    '',
    rows,
  ].join('\n'));
  const parsed = parseJson(answer);
  return Array.isArray(parsed?.order) ? parsed.order.map(String) : [];
}

async function orderByHttp(items, { query, url, model, apiKeyEnv, timeoutMs, fetchImpl, idOf, textOf }) {
  if (!url) throw new Error('http rerank requires a url');
  const headers = { 'content-type': 'application/json' };
  const key = apiKeyEnv ? process.env[apiKeyEnv] : null;
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      query,
      top_n: items.length,
      documents: items.map((item) => oneLine(textOf(item)).slice(0, 2000)),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`rerank http failed: ${response.status}`);
  const payload = await response.json();
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results
    .slice()
    .sort((left, right) => Number(right.relevance_score) - Number(left.relevance_score))
    .map((entry) => idOf(items[Number(entry.index)]))
    .filter(Boolean);
}

function applyOrder(items, order, idOf) {
  const byId = new Map(items.map((item) => [idOf(item), item]));
  const ordered = [];
  for (const id of order) {
    const item = byId.get(id);
    if (!item) continue;
    ordered.push(item);
    byId.delete(id);
  }
  return [...ordered, ...byId.values()];
}

function defaultId(item) {
  return item?.id ?? item?.memory?.id ?? null;
}

function defaultText(item) {
  const memory = item?.memory ?? item;
  return `${memory?.title ?? ''}\n${memory?.body ?? ''}`;
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function parseJson(value) {
  const text = String(value ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function tokens(value) {
  return new Set(oneLine(value).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2));
}

function jaccard(left, right) {
  const a = tokens(left);
  const b = tokens(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}
