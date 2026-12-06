import { loadConfig } from './config.mjs';
import { contentHash } from './sanitize.mjs';

const DEFAULTS = Object.freeze({
  enabled: false,
  provider: 'ollama',
  url: null,
  model: 'nomic-embed-text',
  apiKeyEnv: 'OPENAI_API_KEY',
  timeoutMs: 2000,
  minSimilarity: 0.35,
  scanLimit: 5000,
  backfillLimit: 500,
});

export function embeddingConfig(config = loadConfig()) {
  const raw = config?.embeddings && typeof config.embeddings === 'object' ? config.embeddings : config;
  const merged = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  return {
    enabled: merged.enabled === true,
    provider: merged.provider === 'openai' ? 'openai' : 'ollama',
    url: typeof merged.url === 'string' && merged.url ? merged.url.replace(/\/+$/, '') : null,
    model: String(merged.model || DEFAULTS.model),
    apiKeyEnv: String(merged.apiKeyEnv || DEFAULTS.apiKeyEnv),
    timeoutMs: Math.max(100, Number(merged.timeoutMs) || DEFAULTS.timeoutMs),
    minSimilarity: Math.min(1, Math.max(0, Number(merged.minSimilarity) || DEFAULTS.minSimilarity)),
    scanLimit: Math.max(10, Number(merged.scanLimit) || DEFAULTS.scanLimit),
    backfillLimit: Math.max(1, Number(merged.backfillLimit) || DEFAULTS.backfillLimit),
  };
}

function endpointFor(config) {
  if (config.provider === 'openai') {
    const base = config.url || 'https://api.openai.com';
    if (/\/embeddings$/i.test(base)) return base;
    if (/\/v1$/i.test(base)) return `${base}/embeddings`;
    return `${base}/v1/embeddings`;
  }
  const base = config.url || 'http://127.0.0.1:11434';
  if (/\/api\/embed$/i.test(base)) return base;
  if (/\/api$/i.test(base)) return `${base}/embed`;
  return `${base}/api/embed`;
}

function vectorOf(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const numbers = value.map(Number);
  if (!numbers.every((number) => Number.isFinite(number))) return null;
  return numbers;
}

export async function embedText(text, config = loadConfig(), { fetchImpl = globalThis.fetch } = {}) {
  const cfg = embeddingConfig(config);
  if (!cfg.enabled || !cfg.model || typeof text !== 'string' || !text.trim()) return null;
  if (typeof fetchImpl !== 'function') return null;

  const url = endpointFor(cfg);
  const headers = { 'content-type': 'application/json' };
  if (cfg.provider === 'openai') {
    const key = process.env[cfg.apiKeyEnv];
    if (key) headers.authorization = `Bearer ${key}`;
  }
  const body = cfg.provider === 'openai'
    ? { model: cfg.model, input: text }
    : { model: cfg.model, input: text };

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    if (cfg.provider === 'openai') {
      return vectorOf(payload?.data?.[0]?.embedding);
    }
    return vectorOf(payload?.embeddings?.[0] ?? payload?.embedding);
  } catch {
    return null;
  }
}

export function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = Number(left[index]);
    const b = Number(right[index]);
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export async function loadVectors(db, ids, model) {
  const vectors = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return vectors;
  try {
    const rows = await db.prepare(`SELECT memory_id, vector FROM embeddings
      WHERE model = ? AND memory_id IN (${ids.map(() => '?').join(',')})`)
      .all(model, ...ids);
    for (const row of rows) {
      try {
        const vector = vectorOf(JSON.parse(row.vector));
        if (vector) vectors.set(row.memory_id, vector);
      } catch {}
    }
  } catch {}
  return vectors;
}

export async function embedMemory(db, memory, config = loadConfig()) {
  const cfg = embeddingConfig(config);
  if (!cfg.enabled || !memory?.id) return null;
  const hash = contentHash(memory.title || '', memory.body || '');
  try {
    const existing = await db.prepare('SELECT content_hash FROM embeddings WHERE memory_id = ? AND model = ?')
      .get(memory.id, cfg.model);
    if (existing?.content_hash === hash) return null;
    const vector = await embedText(`${memory.title || ''}\n${memory.body || ''}`.trim(), cfg);
    if (!vector) return null;
    await db.prepare('DELETE FROM embeddings WHERE memory_id = ? AND model = ?').run(memory.id, cfg.model);
    await db.prepare(`INSERT INTO embeddings(memory_id, model, dim, vector, content_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(memory.id, cfg.model, vector.length, JSON.stringify(vector), hash, new Date().toISOString());
    return vector.length;
  } catch {
    return null;
  }
}

export async function embedMemoryBestEffort(db, memory, config = loadConfig()) {
  try {
    return await embedMemory(db, memory, config);
  } catch {
    return null;
  }
}

export async function backfillEmbeddings(db, { config = loadConfig(), limit = null } = {}) {
  const cfg = embeddingConfig(config);
  if (!cfg.enabled) return { enabled: false, embedded: 0, failed: 0, skipped: 0, model: cfg.model };
  const max = Math.max(1, Number(limit) || cfg.backfillLimit);
  let rows = [];
  try {
    rows = await db.prepare(`SELECT m.* FROM memories m
      WHERE m.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.memory_id = m.id AND e.model = ?)
      ORDER BY m.importance DESC, m.updated_at DESC
      LIMIT ?`).all(cfg.model, max);
  } catch {
    return { enabled: true, embedded: 0, failed: 0, skipped: 0, model: cfg.model };
  }

  let embedded = 0;
  let failed = 0;
  for (const row of rows) {
    const result = await embedMemory(db, {
      id: row.id,
      title: row.title,
      body: row.body,
    }, cfg);
    if (result) embedded += 1;
    else failed += 1;
  }
  return { enabled: true, embedded, failed, skipped: 0, model: cfg.model, candidates: rows.length };
}

export async function semanticStats(db) {
  try {
    const active = Number((await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE status = 'active'").get())?.n || 0);
    const embedded = Number((await db.prepare('SELECT COUNT(*) AS n FROM embeddings').get())?.n || 0);
    const model = (await db.prepare('SELECT model FROM embeddings GROUP BY model ORDER BY COUNT(*) DESC LIMIT 1').get())?.model || null;
    return {
      embedded,
      active,
      coverage: active > 0 ? Number((Math.min(embedded, active) / active).toFixed(3)) : 0,
      model,
    };
  } catch {
    return { embedded: 0, active: 0, coverage: 0, model: null };
  }
}
