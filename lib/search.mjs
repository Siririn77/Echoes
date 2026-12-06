import { nowIso } from './db.mjs';
import { scopePriority } from './scope.mjs';
import { rowToMemory } from './store.mjs';
import { graphSupport, GRAPH_MAX_PROBES } from './graph.mjs';
import { visibilityWhere } from './workspace.mjs';
import { escapeLike } from './db/sql.mjs';
import { loadConfig } from './config.mjs';
import { cosineSimilarity, embedText, embeddingConfig, loadVectors } from './embeddings.mjs';
import {
  normalizeText,
  containsCJK,
  cjkRuns,
  wordTokens,
  gramSet,
  diceCoefficient,
} from './text.mjs';

const WEIGHTS = { relevance: 0.5, importance: 0.25, recency: 0.15, scope: 0.1 };
const GRAPH_BOOST_WEIGHT = 0.12;

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

function clamp(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

export function ftsQuery(text) {
  const tokens = [...new Set(wordTokens(text))];
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replaceAll('"', '')}"`).join(' OR ');
}

export function trigramQuery(text) {
  const runs = cjkRuns(text).filter((run) => [...run].length >= 3);
  if (runs.length === 0) return null;
  return runs.map((run) => `"${run.replaceAll('"', '""')}"`).join(' OR ');
}

function filters({ projectId, sessionId, kinds, includeInactive, identity }, alias = 'm') {
  const prefix = `${alias}.`;
  const parts = [];
  const params = [];

  if (includeInactive) {
    parts.push(`${prefix}status != 'deleted'`);
  } else {
    parts.push(`${prefix}status = 'active'`);
    parts.push(`(${prefix}expires_at IS NULL OR ${prefix}expires_at > ?)`);
    params.push(nowIso());
  }

  const scopeParts = [`${prefix}scope = 'global'`];
  if (projectId) {
    scopeParts.push(`${prefix}scope = ?`);
    params.push(`project:${projectId}`);
  }
  if (sessionId) {
    scopeParts.push(`${prefix}scope = ?`);
    params.push(`session:${sessionId}`);
  }
  parts.push(`(${scopeParts.join(' OR ')})`);

  if (Array.isArray(kinds) && kinds.length > 0) {
    parts.push(`${prefix}kind IN (${kinds.map(() => '?').join(',')})`);
    params.push(...kinds);
  }

  const visible = visibilityWhere(identity, alias);
  if (visible.sql) {
    parts.push(visible.sql);
    params.push(...visible.params);
  }

  return { sql: parts.join(' AND '), params };
}

export function recencyScore(timestamp, now = Date.now(), halfLifeDays = 90) {
  if (!timestamp) return 0.3;
  const ageDays = Math.max(0, (now - Date.parse(timestamp)) / 86400000);
  if (!Number.isFinite(ageDays)) return 0.3;
  return Math.pow(0.5, ageDays / Math.max(1, halfLifeDays));
}

export function scoreMemory({
  relevance = 0,
  importance = 0.5,
  lastUsedAt,
  createdAt,
  scope,
  now = Date.now(),
  halfLifeDays = 90,
}) {
  return (
    WEIGHTS.relevance * clamp01(relevance)
    + WEIGHTS.importance * clamp01(importance)
    + WEIGHTS.recency * recencyScore(lastUsedAt || createdAt, now, halfLifeDays)
    + WEIGHTS.scope * (scopePriority(scope) / 3)
  );
}

function normalizeLexical(rows) {
  const raw = rows.map((row) => (row.rank == null ? 0.55 : -Number(row.rank)));
  const min = Math.min(...raw);
  const max = Math.max(...raw);
  const span = max - min;
  return rows.map((row, index) => {
    if (row.rank == null) return 0.55;
    return span > 0 ? (raw[index] - min) / span : 1;
  });
}

export function remoteTerms(text) {
  const terms = new Set();
  for (const token of wordTokens(text)) {
    if (token.length >= 2) terms.add(token);
  }
  for (const run of cjkRuns(text)) {
    const chars = [...run];
    if (chars.length >= 2) terms.add(run);
    if (chars.length > 3) {
      for (let index = 0; index + 1 < chars.length && index < 12; index += 1) {
        terms.add(`${chars[index]}${chars[index + 1]}`);
      }
    }
  }
  return [...terms].slice(0, 16);
}

async function searchWithFts(db, { normalized, filter, maxResults }) {
  const lexical = [];
  const wordExpr = ftsQuery(normalized);
  if (wordExpr) {
    try {
      lexical.push(...await db.prepare(`SELECT m.*, bm25(memories_fts) AS rank
        FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
        WHERE memories_fts MATCH ? AND ${filter.sql}
        LIMIT 200`).all(wordExpr, ...filter.params));
    } catch {}
  }

  const trigram = [];
  const triExpr = trigramQuery(normalized);
  if (triExpr) {
    try {
      trigram.push(...await db.prepare(`SELECT m.*, bm25(memories_fts_tri) AS rank
        FROM memories_fts_tri JOIN memories m ON m.rowid = memories_fts_tri.rowid
        WHERE memories_fts_tri MATCH ? AND ${filter.sql}
        LIMIT 200`).all(triExpr, ...filter.params));
    } catch {}
  }

  if (lexical.length === 0 && trigram.length === 0) {
    const like = `%${escapeLike(normalized)}%`;
    lexical.push(...await db.prepare(`SELECT m.*, NULL AS rank FROM memories m
      WHERE (m.title LIKE ? ESCAPE '!' OR m.body LIKE ? ESCAPE '!') AND ${filter.sql}
      LIMIT 200`).all(like, like, ...filter.params));
  }

  const merged = new Map();
  const put = (row, relevance) => {
    const previous = merged.get(row.id);
    if (!previous || relevance > previous.relevance) merged.set(row.id, { row, relevance });
  };
  normalizeLexical(lexical).forEach((relevance, index) => put(lexical[index], relevance));
  for (const row of trigram) put(row, 0.85);
  return { merged, scannedRelevance: new Map() };
}

async function searchWithSql(db, { normalized, filter, maxResults, ngramScanLimit }) {
  const terms = remoteTerms(normalized);
  const termsForQuery = terms.length > 0 ? terms : [normalized.slice(0, 64)].filter(Boolean);
  const operator = db.dialect === 'postgres' ? 'ILIKE' : 'LIKE';
  const clauses = [];
  const params = [];
  for (const term of termsForQuery) {
    const like = `%${escapeLike(term)}%`;
    clauses.push(`(m.title ${operator} ? ESCAPE '!' OR m.body ${operator} ? ESCAPE '!')`);
    params.push(like, like);
  }
  const rows = clauses.length > 0
    ? await db.prepare(`SELECT m.* FROM memories m
        WHERE (${clauses.join(' OR ')}) AND ${filter.sql}
        ORDER BY m.pinned DESC, m.importance DESC, m.updated_at DESC
        LIMIT 200`).all(...params, ...filter.params)
    : [];

  const merged = new Map();
  const queryGrams = gramSet(normalized);
  for (const row of rows) {
    const similarity = Math.max(
      diceCoefficient(queryGrams, gramSet(row.title)),
      diceCoefficient(queryGrams, gramSet(row.body)),
    );
    merged.set(row.id, { row, relevance: Math.max(0.55, Math.min(1, similarity * 1.1)) });
  }
  return { merged, queryGrams };
}

export async function searchMemories(db, {
  query,
  projectId,
  sessionId,
  kinds,
  limit = 10,
  includeInactive = false,
  halfLifeDays = 90,
  ngramScanLimit = 2000,
  graphBoost = true,
  identity = null,
  embeddings = undefined,
} = {}) {
  const text = String(query ?? '').trim();
  if (!text) return [];
  const normalized = normalizeText(text);
  const maxResults = Math.min(100, Math.max(1, Number(limit) || 10));
  const filter = filters({ projectId, sessionId, kinds, includeInactive, identity });

  const { merged, queryGrams } = db.capabilities.fts
    ? await searchWithFts(db, { normalized, filter, maxResults })
    : await searchWithSql(db, { normalized, filter, maxResults, ngramScanLimit });

  const grams = queryGrams ?? gramSet(normalized);
  const needsScan = containsCJK(normalized) || merged.size < maxResults * 2;
  if (needsScan && grams.size > 0) {
    const scanFilter = filters({ projectId, sessionId, kinds, includeInactive, identity });
    const candidates = await db.prepare(`SELECT m.* FROM memories m
      WHERE ${scanFilter.sql}
      ORDER BY m.importance DESC, m.updated_at DESC
      LIMIT ?`).all(...scanFilter.params, Math.min(10000, Math.max(50, Number(ngramScanLimit) || 2000)));
    for (const row of candidates) {
      const similarity = Math.max(
        diceCoefficient(grams, gramSet(row.title)),
        diceCoefficient(grams, gramSet(row.body)),
      );
      if (similarity < 0.12) continue;
      const relevance = Math.min(1, similarity * 1.1);
      const previous = merged.get(row.id);
      if (!previous || relevance > previous.relevance) merged.set(row.id, { row, relevance });
    }
  }

  const semantic = embeddings === false ? { enabled: false } : embeddingConfig(embeddings ?? loadConfig().embeddings);
  if (semantic.enabled) {
    const vector = await embedText(text, semantic);
    if (vector) {
      const semanticFilter = filters({ projectId, sessionId, kinds, includeInactive, identity });
      const rows = await db.prepare(`SELECT m.* FROM memories m
        WHERE ${semanticFilter.sql}
          AND EXISTS (SELECT 1 FROM embeddings e WHERE e.memory_id = m.id AND e.model = ?)
        ORDER BY m.importance DESC, m.updated_at DESC
        LIMIT ?`)
        .all(...semanticFilter.params, semantic.model, semantic.scanLimit);
      const vectors = await loadVectors(db, rows.map((row) => row.id), semantic.model);
      for (const row of rows) {
        const candidate = vectors.get(row.id);
        if (!candidate) continue;
        const similarity = cosineSimilarity(vector, candidate);
        if (similarity < semantic.minSimilarity) continue;
        const relevance = Math.min(1, similarity);
        const previous = merged.get(row.id);
        if (!previous || relevance > previous.relevance) merged.set(row.id, { row, relevance });
      }
    }
  }

  if (merged.size === 0) return [];

  const now = Date.now();
  const scored = [...merged.values()].map(({ row, relevance }) => {
    const memory = rowToMemory(row);
    const score = scoreMemory({
      relevance,
      importance: memory.importance,
      lastUsedAt: memory.lastUsedAt,
      createdAt: memory.createdAt,
      scope: memory.scope,
      now,
      halfLifeDays,
    });
    return { memory, score, relevance, support: 0 };
  });

  if (graphBoost && scored.length > 1) {
    const probes = [...scored]
      .sort((left, right) => right.score - left.score)
      .slice(0, GRAPH_MAX_PROBES);
    const support = await graphSupport(db, {
      ids: probes.map((entry) => entry.memory.id),
      projectId,
      sessionId,
      identity,
    });
    for (const entry of scored) {
      const value = support.get(entry.memory.id) || 0;
      if (value <= 0) continue;
      entry.support = Number(value.toFixed(3));
      entry.score *= 1 + GRAPH_BOOST_WEIGHT * value;
    }
  }

  scored.sort((left, right) => right.score - left.score || right.memory.importance - left.memory.importance);
  return scored.slice(0, maxResults);
}

export async function findSimilarMemories(db, {
  text,
  title = '',
  body = '',
  projectId,
  sessionId,
  threshold = 0.8,
  scanLimit = 500,
  max = 5,
  identity = null,
} = {}) {
  const combined = `${text ?? ''} ${title} ${body}`.trim();
  if (!combined) return [];
  const grams = gramSet(combined);
  if (grams.size === 0) return [];
  const filter = filters({ projectId, sessionId, includeInactive: false, identity });
  const rows = await db.prepare(`SELECT m.* FROM memories m
    WHERE ${filter.sql}
    ORDER BY m.importance DESC, m.updated_at DESC
    LIMIT ?`).all(...filter.params, Math.min(2000, Math.max(1, scanLimit)));

  return rows
    .map((row) => ({
      row,
      similarity: diceCoefficient(grams, gramSet(`${row.title}\n${row.body}`)),
    }))
    .filter((entry) => entry.similarity >= threshold)
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, Math.max(1, max))
    .map((entry) => ({ ...rowToMemory(entry.row), similarity: Number(entry.similarity.toFixed(3)) }));
}

export async function findNearDuplicates(db, { threshold = 0.85, scanLimit = 500, max = 50 } = {}) {
  const rows = await db.prepare("SELECT * FROM memories WHERE status = 'active' ORDER BY scope, importance DESC LIMIT ?")
    .all(Math.min(1000, Math.max(2, scanLimit)));
  const prepared = rows.map((row) => ({ row, grams: gramSet(`${row.title}\n${row.body}`) }));
  const pairs = [];

  for (let left = 0; left < prepared.length; left += 1) {
    for (let right = left + 1; right < prepared.length; right += 1) {
      if (prepared[left].row.scope !== prepared[right].row.scope) continue;
      const similarity = diceCoefficient(prepared[left].grams, prepared[right].grams);
      if (similarity < threshold) continue;
      pairs.push({
        similarity: Number(similarity.toFixed(3)),
        a: rowToMemory(prepared[left].row),
        b: rowToMemory(prepared[right].row),
      });
      if (pairs.length >= max * 4) break;
    }
    if (pairs.length >= max * 4) break;
  }

  pairs.sort((left, right) => right.similarity - left.similarity);
  return pairs.slice(0, max);
}
