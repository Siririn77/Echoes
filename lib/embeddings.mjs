import { loadConfig } from './config.mjs';
import { contentHash } from './sanitize.mjs';
import { vectorColumn } from './db/schema.mjs';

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
    // A gateway under load answers 429 or 5xx and the old code turned that into a
    // silent null: the memory simply never got a vector, and nothing said so.
    // Three attempts with a short backoff, then give up and let the caller count it.
    let response = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (response.ok) break;
      if (response.status !== 429 && response.status < 500) return null;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
    if (!response || !response.ok) return null;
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
  if (!left || !right || left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function decodeVector(value) {
  if (value instanceof Uint8Array) {
    const bytes = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return bytes.byteLength % 4 === 0 ? new Float32Array(bytes) : null;
  }
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.charCodeAt(0) === 91) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) && parsed.length > 0 ? Float32Array.from(parsed) : null;
    } catch {
      return null;
    }
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return null;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export function encodeVector(vector) {
  return Buffer.from(Float32Array.from(vector).buffer).toString('base64');
}

const VECTOR_BATCH = 400;

export async function loadVectors(db, ids, model) {
  const vectors = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return vectors;
  const unique = [...new Set(ids.map(String))];
  for (let index = 0; index < unique.length; index += VECTOR_BATCH) {
    const batch = unique.slice(index, index + VECTOR_BATCH);
    try {
      const rows = await db.prepare(`SELECT memory_id, ${vectorColumn(db.dialect)} AS vector FROM embeddings
        WHERE model = ? AND memory_id IN (${batch.map(() => '?').join(',')})`)
        .all(model, ...batch);
      for (const row of rows) {
        try {
          const vector = decodeVector(row.vector);
          if (vector) vectors.set(row.memory_id, vector);
        } catch {}
      }
    } catch {}
  }
  return vectors;
}

export async function loadChunkVectors(db, ids, model) {
  const chunks = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return chunks;
  const unique = [...new Set(ids.map(String))];
  for (let index = 0; index < unique.length; index += VECTOR_BATCH) {
    const batch = unique.slice(index, index + VECTOR_BATCH);
    try {
      const rows = await db.prepare(`SELECT memory_id, chunk_index, start_offset, end_offset, ${vectorColumn(db.dialect)} AS vector FROM embedding_chunks
        WHERE model = ? AND memory_id IN (${batch.map(() => '?').join(',')})`)
        .all(model, ...batch);
      for (const row of rows) {
        try {
          const vector = decodeVector(row.vector);
          if (!vector) continue;
          if (!chunks.has(row.memory_id)) chunks.set(row.memory_id, []);
          chunks.get(row.memory_id).push({ index: row.chunk_index, start: row.start_offset, end: row.end_offset, vector });
        } catch {}
      }
    } catch {}
  }
  return chunks;
}

export const CHUNK_MAX_CHARS = Number(process.env.ECHOES_CHUNK_MAX_CHARS) || 120;
export const CHUNK_MIN_BODY_CHARS = 800;

export function chunkText(body, { maxChars = CHUNK_MAX_CHARS, minBodyChars = CHUNK_MIN_BODY_CHARS } = {}) {
  const text = String(body ?? '');
  if (text.length <= minBodyChars) return [];
  const sentences = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?\u2026]+\s*|\n+/g)) {
    const end = match.index + match[0].length;
    sentences.push([start, end]);
    start = end;
  }
  if (start < text.length) sentences.push([start, text.length]);
  const pieces = [];
  for (const [from, to] of sentences) {
    if (to - from <= maxChars) {
      pieces.push([from, to]);
      continue;
    }
    for (let offset = from; offset < to; offset += maxChars) pieces.push([offset, Math.min(to, offset + maxChars)]);
  }
  const chunks = [];
  let first = 0;
  for (let index = 0; index < pieces.length; index += 1) {
    if (index > first && pieces[index][1] - pieces[first][0] > maxChars) {
      chunks.push([pieces[first][0], pieces[index - 1][1]]);
      first = index - 1 > first ? index - 1 : index;
    }
  }
  if (pieces.length > 0) chunks.push([pieces[first][0], pieces[pieces.length - 1][1]]);
  return chunks.map(([start, end]) => ({ start, end }));
}

async function embedChunks(db, memory, cfg, hash) {
  const body = memory.body || '';
  const chunks = chunkText(body);
  // One chunk spanning the whole body carries no more information than the
  // memory-level vector, which was just computed from the same text. Embedding it
  // again doubles the bill and the wall time for nothing.
  if (chunks.length <= 1) return 0;
  await db.prepare('DELETE FROM embedding_chunks WHERE memory_id = ? AND model = ?').run(memory.id, cfg.model);
  for (const [index, chunk] of chunks.entries()) {
    const vector = await embedText(`${memory.title || ''}\n${body.slice(chunk.start, chunk.end)}`.trim(), cfg);
    if (!vector) continue;
    await db.prepare(`INSERT INTO embedding_chunks(memory_id, model, chunk_index, start_offset, end_offset, dim, ${vectorColumn(db.dialect)}, content_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(memory.id, cfg.model, index, chunk.start, chunk.end, vector.length, encodeVector(vector), hash, new Date().toISOString());
  }
  return chunks.length;
}

export async function embedMemory(db, memory, config = loadConfig()) {
  const cfg = embeddingConfig(config);
  if (!cfg.enabled || !memory?.id) return null;
  const hash = contentHash(memory.title || '', memory.body || '');
  let vector = null;
  try {
    const existing = await db.prepare('SELECT content_hash, dim FROM embeddings WHERE memory_id = ? AND model = ?')
      .get(memory.id, cfg.model);
    if (existing?.content_hash === hash) {
      const expected = chunkText(memory.body || '').length;
      const have = expected > 0
        ? Number((await db.prepare('SELECT COUNT(*) AS n FROM embedding_chunks WHERE memory_id = ? AND model = ?').get(memory.id, cfg.model)).n)
        : 0;
      if (have >= expected) return null;
      await embedChunks(db, memory, cfg, hash);
      return existing.dim || null;
    }
    vector = await embedText(`${memory.title || ''}\n${memory.body || ''}`.trim(), cfg);
    if (!vector) return null;
    await db.prepare('DELETE FROM embeddings WHERE memory_id = ? AND model = ?').run(memory.id, cfg.model);
    await db.prepare(`INSERT INTO embeddings(memory_id, model, dim, ${vectorColumn(db.dialect)}, content_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(memory.id, cfg.model, vector.length, encodeVector(vector), hash, new Date().toISOString());
  } catch {
    return null;
  }
  try {
    await embedChunks(db, memory, cfg, hash);
  } catch {}
  return vector.length;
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
  let repaired = 0;
  try {
    const chunkless = await db.prepare(`SELECT m.* FROM memories m
      WHERE m.status = 'active' AND LENGTH(m.body) > ?
        AND EXISTS (SELECT 1 FROM embeddings e WHERE e.memory_id = m.id AND e.model = ?)
        AND NOT EXISTS (SELECT 1 FROM embedding_chunks c WHERE c.memory_id = m.id AND c.model = ?)
      LIMIT ?`).all(CHUNK_MIN_BODY_CHARS, cfg.model, cfg.model, max);
    for (const row of chunkless) {
      if (await embedMemory(db, { id: row.id, title: row.title, body: row.body }, cfg)) repaired += 1;
    }
  } catch {}
  return { enabled: true, embedded, chunked: repaired, failed, skipped: 0, model: cfg.model, candidates: rows.length };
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
