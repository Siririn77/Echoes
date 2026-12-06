import { nowIso } from './db.mjs';
import { scopePriority } from './scope.mjs';
import { rowToMemory } from './store.mjs';
import {
  normalizeText,
  containsCJK,
  cjkRuns,
  wordTokens,
  gramSet,
  diceCoefficient,
} from './text.mjs';

const WEIGHTS = { relevance: 0.5, importance: 0.25, recency: 0.15, scope: 0.1 };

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

function filters({ projectId, sessionId, kinds, includeInactive }, alias = 'm') {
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

export function searchMemories(db, {
  query,
  projectId,
  sessionId,
  kinds,
  limit = 10,
  includeInactive = false,
  halfLifeDays = 90,
  ngramScanLimit = 2000,
} = {}) {
  const text = String(query ?? '').trim();
  if (!text) return [];
  const normalized = normalizeText(text);
  const maxResults = Math.min(100, Math.max(1, Number(limit) || 10));
  const filter = filters({ projectId, sessionId, kinds, includeInactive });

  const lexical = [];
  const wordExpr = ftsQuery(normalized);
  if (wordExpr) {
    try {
      lexical.push(...db.prepare(`SELECT m.*, bm25(memories_fts) AS rank
        FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
        WHERE memories_fts MATCH ? AND ${filter.sql}
        LIMIT 200`).all(wordExpr, ...filter.params));
    } catch {}
  }

  const trigram = [];
  const triExpr = trigramQuery(normalized);
  if (triExpr) {
    try {
      trigram.push(...db.prepare(`SELECT m.*, bm25(memories_fts_tri) AS rank
        FROM memories_fts_tri JOIN memories m ON m.rowid = memories_fts_tri.rowid
        WHERE memories_fts_tri MATCH ? AND ${filter.sql}
        LIMIT 200`).all(triExpr, ...filter.params));
    } catch {}
  }

  if (lexical.length === 0 && trigram.length === 0) {
    const escaped = normalized.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
    const like = `%${escaped}%`;
    lexical.push(...db.prepare(`SELECT m.*, NULL AS rank FROM memories m
      WHERE (m.title LIKE ? ESCAPE '\\' OR m.body LIKE ? ESCAPE '\\') AND ${filter.sql}
      LIMIT 200`).all(like, like, ...filter.params));
  }

  const needsScan = containsCJK(normalized)
    || lexical.length + trigram.length < maxResults * 2;
  const scanned = [];
  if (needsScan) {
    const scanFilter = filters({ projectId, sessionId, kinds, includeInactive });
    const candidates = db.prepare(`SELECT m.* FROM memories m
      WHERE ${scanFilter.sql}
      ORDER BY m.importance DESC, m.updated_at DESC
      LIMIT ?`).all(...scanFilter.params, Math.min(10000, Math.max(50, Number(ngramScanLimit) || 2000)));
    const queryGrams = gramSet(normalized);
    if (queryGrams.size > 0) {
      for (const row of candidates) {
        const similarity = Math.max(
          diceCoefficient(queryGrams, gramSet(row.title)),
          diceCoefficient(queryGrams, gramSet(row.body)),
        );
        if (similarity >= 0.12) {
          scanned.push({ row, relevance: Math.min(1, similarity * 1.1) });
        }
      }
    }
  }

  const merged = new Map();
  const put = (row, relevance) => {
    const previous = merged.get(row.id);
    if (!previous || relevance > previous.relevance) {
      merged.set(row.id, { row, relevance });
    }
  };

  normalizeLexical(lexical).forEach((relevance, index) => put(lexical[index], relevance));
  for (const row of trigram) put(row, 0.85);
  for (const { row, relevance } of scanned) put(row, relevance);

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
    return { memory, score, relevance };
  });

  scored.sort((left, right) => right.score - left.score || right.memory.importance - left.memory.importance);
  return scored.slice(0, maxResults);
}

export function findSimilarMemories(db, {
  text,
  title = '',
  body = '',
  projectId,
  sessionId,
  threshold = 0.8,
  scanLimit = 500,
  max = 5,
} = {}) {
  const combined = `${text ?? ''} ${title} ${body}`.trim();
  if (!combined) return [];
  const grams = gramSet(combined);
  if (grams.size === 0) return [];
  const filter = filters({ projectId, sessionId, includeInactive: false });
  const rows = db.prepare(`SELECT m.* FROM memories m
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

export function findNearDuplicates(db, { threshold = 0.85, scanLimit = 500, max = 50 } = {}) {
  const rows = db.prepare("SELECT * FROM memories WHERE status = 'active' ORDER BY scope, importance DESC LIMIT ?")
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
