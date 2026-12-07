import { nowIso } from './db.mjs';
import { scopePriority } from './scope.mjs';
import { rowToMemory } from './store.mjs';
import { graphSupport, GRAPH_MAX_PROBES } from './graph.mjs';
import { expandByGraph } from './graph-search.mjs';
import { edgeCoverage } from './links.mjs';
import { diversify, rerankHits } from './rerank.mjs';
import { visibilityWhere } from './workspace.mjs';
import { escapeLike } from './db/sql.mjs';
import { loadConfig } from './config.mjs';
import { cosineSimilarity, embedText, embeddingConfig, loadChunkVectors, loadVectors } from './embeddings.mjs';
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
export const RRF_K = 60;
export const MEANING_TIE_BAND = 0.01;
export const WORDING_TIE_BAND = 0.02;
export const RECENCY_TIE_BAND = 0.01;
export const SCORE_TIE_BAND = 0.01;

function compareWording(left, right) {
  const delta = right - left;
  const base = Math.max(Math.abs(left), Math.abs(right), 1e-9);
  return Math.abs(delta) / base > WORDING_TIE_BAND ? delta : 0;
}

function identifierTier(entry) {
  if (!entry.identifier) return 0;
  return entry.hasPath ? 2 : 1;
}

function compareMatch(left, right) {
  const tierDelta = identifierTier(left) - identifierTier(right);
  if (tierDelta !== 0) return -tierDelta;
  // Порядок задаёт итоговый балл: слияние уже сложило все руки, и повторная
  // сортировка по одному сигналу выбрасывала вклад остальных.
  if (Math.abs(right.score - left.score) > SCORE_TIE_BAND) return right.score - left.score;
  const leftMeaning = left.cosine > 0;
  const rightMeaning = right.cosine > 0;
  if (leftMeaning && rightMeaning) {
    const delta = right.cosine - left.cosine;
    if (Math.abs(delta) > MEANING_TIE_BAND) return delta;
  } else if (leftMeaning !== rightMeaning) {
    return leftMeaning ? -1 : 1;
  } else {
    const delta = compareWording(left.wording, right.wording);
    if (delta !== 0) return delta;
  }
  if (right.support !== left.support) return right.support - left.support;
  const delta = compareWording(left.wording, right.wording);
  if (delta !== 0) return delta;
  if (Math.abs(right.recency - left.recency) > RECENCY_TIE_BAND) return right.recency - left.recency;
  if (right.memory.importance !== left.memory.importance) return right.memory.importance - left.memory.importance;
  return left.memory.id.localeCompare(right.memory.id);
}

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

const SUPERSEDE_SCOPE_COLUMNS = ['scope', 'project', 'session', 'owner', 'team', 'visibility'];
const SUPERSEDE_SCOPE_FIELDS = ['scope', 'project_id', 'session_id', 'owner', 'team_id', 'visibility'];
const IDENTIFIER_PATH_RE = /\b[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*\.[A-Za-z0-9]{1,8}\b|\b[A-Za-z0-9_-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|kt|rb|php|json|ya?ml|toml|md|sh|sql|css|html)\b/;

async function chainedSuppressions(db) {
  const rows = await db.prepare(`SELECT l.src, l.dst, s.status AS src_status,
      s.scope AS src_scope, s.project_id AS src_project, s.session_id AS src_session,
      s.owner AS src_owner, s.team_id AS src_team, s.visibility AS src_visibility,
      d.scope AS dst_scope, d.project_id AS dst_project, d.session_id AS dst_session,
      d.owner AS dst_owner, d.team_id AS dst_team, d.visibility AS dst_visibility
    FROM links l JOIN memories s ON s.id = l.src JOIN memories d ON d.id = l.dst
    WHERE l.relation = 'supersedes'`).all();
  if (rows.length === 0) return new Set();
  const sameScope = (row) => SUPERSEDE_SCOPE_COLUMNS.every((column) => (row[`src_${column}`] ?? '') === (row[`dst_${column}`] ?? ''));
  const outgoing = new Map();
  for (const row of rows) {
    if (!outgoing.has(row.src)) outgoing.set(row.src, []);
    outgoing.get(row.src).push(row);
  }
  const seen = new Set();
  const queue = [];
  for (const row of rows) {
    if (row.src_status !== 'active' || !sameScope(row) || seen.has(row.dst)) continue;
    seen.add(row.dst);
    queue.push(row.dst);
  }
  const suppressed = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    for (const edge of outgoing.get(id) ?? []) {
      if (seen.has(edge.dst) || !sameScope(edge)) continue;
      seen.add(edge.dst);
      suppressed.add(edge.dst);
      queue.push(edge.dst);
    }
  }
  return suppressed;
}

function filters({ projectId, sessionId, kinds, includeInactive, identity, suppressed = null }, alias = 'm') {
  const prefix = `${alias}.`;
  const parts = [];
  const params = [];

  if (includeInactive) {
    parts.push(`${prefix}status != 'deleted'`);
  } else {
    parts.push(`${prefix}status = 'active'`);
    parts.push(`(${prefix}expires_at IS NULL OR ${prefix}expires_at > ?)`);
    params.push(nowIso());
    parts.push(`NOT EXISTS (SELECT 1 FROM links sl
      WHERE sl.dst = ${prefix}id AND sl.relation = 'supersedes'
        AND EXISTS (SELECT 1 FROM memories ss
          WHERE ss.id = sl.src AND ss.status = 'active'
            AND ${SUPERSEDE_SCOPE_FIELDS.map((key) => `COALESCE(ss.${key}, '') = COALESCE(${prefix}${key}, '')`).join(' AND ')}))`);
    if (suppressed && suppressed.size > 0) {
      const ids = [...suppressed].slice(0, 400);
      parts.push(`${prefix}id NOT IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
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

const IDENTIFIER_RE = /[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[a-z]+\/[A-Za-z0-9_./-]+|\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/g;

export function identifierTokens(text) {
  const found = new Set();
  for (const match of String(text ?? '').matchAll(IDENTIFIER_RE)) {
    const token = match[0].replace(/[.,;:!?)\]]+$/, '');
    if (token.length >= 4) found.add(token);
  }
  return [...found].slice(0, 4);
}

function rankDesc(entries) {
  return entries
    .filter((entry) => Number.isFinite(entry.score))
    .sort((left, right) => right.score - left.score)
    .map((entry) => ({ id: entry.id, score: entry.score }));
}

export function fuseRanks(lists, { k = RRF_K, weights = null } = {}) {
  const fused = new Map();
  const present = lists.filter((list) => {
    const entries = Array.isArray(list) ? list : list?.entries;
    return Array.isArray(entries) && entries.length > 0;
  });
  present.forEach((list, position) => {
    const entries = Array.isArray(list) ? list : list.entries;
    const weight = Number(
      (Array.isArray(list) ? null : list.weight) ?? weights?.[position] ?? 1,
    );
    if (!(weight > 0)) return;
    entries.forEach((entry, index) => {
      const current = fused.get(entry.id) || { rrf: 0 };
      current.rrf += weight / (k + index + 1);
      fused.set(entry.id, current);
    });
  });
  const max = Math.max(0, ...[...fused.values()].map((entry) => entry.rrf));
  for (const entry of fused.values()) entry.relevance = max > 0 ? entry.rrf / max : 0;
  return fused;
}

async function identifierRows(db, { filter, identifiers }) {
  const operator = db.dialect === 'postgres' ? 'ILIKE' : 'LIKE';
  const clauses = [];
  const params = [];
  for (const token of identifiers) {
    const like = `%${escapeLike(token)}%`;
    clauses.push(`(m.title ${operator} ? ESCAPE '!' OR m.body ${operator} ? ESCAPE '!')`);
    params.push(like, like);
  }
  const lowered = identifiers.map((token) => token.toLowerCase());
  const rows = await db.prepare(`SELECT m.* FROM memories m
    WHERE (${clauses.join(' OR ')}) AND ${filter.sql}
    LIMIT 200`).all(...params, ...filter.params);
  return rows
    .map((row) => {
      const text = `${row.title}\n${row.body}`.toLowerCase();
      return { row, score: lowered.filter((token) => text.includes(token)).length };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score);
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

  const ranked = lexical
    .map((row) => ({ row, score: row.rank == null ? -Number.MIN_SAFE_INTEGER : -Number(row.rank) }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((left, right) => right.score - left.score);
  return { lexical: ranked, gramRows: trigram };
}

async function searchWithSql(db, { normalized, filter, grams }) {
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

  const lexical = rows
    .map((row) => ({
      row,
      score: Math.max(
        diceCoefficient(grams, gramSet(row.title)),
        diceCoefficient(grams, gramSet(row.body)),
      ),
    }))
    .sort((left, right) => right.score - left.score);
  return { lexical, gramRows: [] };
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
  // По умолчанию выключен: на автоматических рёбрах обход тянет в выдачу
  // соседей «по общему слову» и вытесняет настоящие находки. Включать вместе
  // с рёбрами, которые кто-то считает осмысленными.
  graphSearch = false,
  rerank = null,
  diversifySelection = null,
  identity = null,
  embeddings = undefined,
  includeSuspicious = false,
} = {}) {
  const text = String(query ?? '').trim();
  if (!text) return [];
  const normalized = normalizeText(text);
  const maxResults = Math.min(100, Math.max(1, Number(limit) || 10));
  const config = loadConfig();
  const weights = config.fusion?.weights || {};
  const graphLimits = config.fusion?.graph || {};
  const semantic = embeddings === false ? { enabled: false } : embeddingConfig(embeddings ?? config.embeddings);
  const embeddingPromise = semantic.enabled ? embedText(text, semantic) : Promise.resolve(null);
  const suppressed = includeInactive ? null : await chainedSuppressions(db);
  const filter = filters({ projectId, sessionId, kinds, includeInactive, identity, suppressed });

  const grams = gramSet(normalized);
  const rows = new Map();
  const identifierHits = new Set();
  const keep = (row) => {
    if (row && !rows.has(row.id)) rows.set(row.id, row);
  };
  const lists = [];

  const lexical = db.capabilities.fts
    ? await searchWithFts(db, { normalized, filter })
    : await searchWithSql(db, { normalized, filter, grams });
  lexical.lexical.forEach((entry) => keep(entry.row));

  const identifiers = identifierTokens(text);
  const gramScores = new Map();
  for (const row of lexical.lexical) gramScores.set(row.row.id, 0);
  for (const row of lexical.gramRows) {
    keep(row);
    gramScores.set(row.id, Math.max(gramScores.get(row.id) ?? 0, diceCoefficient(grams, gramSet(`${row.title}\n${row.body}`))));
  }

  const needsScan = containsCJK(normalized) || lexical.lexical.length < maxResults * 2;
  if (needsScan && grams.size > 0) {
    const scanFilter = filters({ projectId, sessionId, kinds, includeInactive, identity, suppressed });
    const candidates = await db.prepare(`SELECT m.* FROM memories m
      WHERE ${scanFilter.sql}
      ORDER BY m.importance DESC, m.updated_at DESC
      LIMIT ?`).all(...scanFilter.params, Math.min(10000, Math.max(50, Number(ngramScanLimit) || 2000)));
    for (const row of candidates) {
      const dice = Math.max(
        diceCoefficient(grams, gramSet(row.title)),
        diceCoefficient(grams, gramSet(row.body)),
      );
      if (dice < 0.12) continue;
      gramScores.set(row.id, Math.max(gramScores.get(row.id) ?? 0, dice));
      keep(row);
    }
  }

  const lexicalScores = new Map();
  const wordScores = lexical.lexical.map((entry) => entry.score).filter((score) => Number.isFinite(score));
  if (wordScores.length > 0) {
    const min = Math.min(...wordScores);
    const span = Math.max(...wordScores) - min;
    lexical.lexical.forEach((entry) => {
      if (!Number.isFinite(entry.score)) return;
      lexicalScores.set(entry.row.id, span > 0 ? (entry.score - min) / span : 1);
    });
  }
  const maxDice = Math.max(0, ...gramScores.values());
  for (const [id, dice] of gramScores) {
    lexicalScores.set(id, Math.max(lexicalScores.get(id) ?? 0, maxDice > 0 ? dice / maxDice : 0));
  }
  if (lexicalScores.size > 0) {
    lists.push({ name: 'lexical', entries: rankDesc([...lexicalScores].map(([id, score]) => ({ id, score }))), weight: weights.lexical });
  }

  if (identifiers.length > 0) {
    const ranked = await identifierRows(db, { filter, identifiers });
    ranked.forEach((entry) => {
      keep(entry.row);
      identifierHits.add(entry.row.id);
    });
    if (ranked.length > 0) {
      lists.push({ name: 'identifier', entries: rankDesc(ranked.map((entry) => ({ id: entry.row.id, score: entry.score }))), weight: weights.identifier });
    }
  }

  const cosines = new Map();
  const snippets = new Map();
  if (semantic.enabled) {
    const vector = await embeddingPromise;
    if (vector) {
      const semanticFilter = filters({ projectId, sessionId, kinds, includeInactive, identity, suppressed });
      const vectorRows = await db.prepare(`SELECT m.* FROM memories m
        WHERE ${semanticFilter.sql}
          AND EXISTS (SELECT 1 FROM embeddings e WHERE e.memory_id = m.id AND e.model = ?)
        ORDER BY m.importance DESC, m.updated_at DESC
        LIMIT ?`)
        .all(...semanticFilter.params, semantic.model, semantic.scanLimit);
      const vectors = await loadVectors(db, vectorRows.map((row) => row.id), semantic.model);
      for (const row of vectorRows) {
        const candidate = vectors.get(row.id);
        if (!candidate) continue;
        const similarity = cosineSimilarity(vector, candidate);
        if (similarity < semantic.minSimilarity) continue;
        cosines.set(row.id, similarity);
        keep(row);
      }
      const chunkVectors = await loadChunkVectors(db, vectorRows.map((row) => row.id), semantic.model);
      for (const row of vectorRows) {
        const chunks = chunkVectors.get(row.id);
        if (!chunks) continue;
        let best = null;
        for (const chunk of chunks) {
          const similarity = cosineSimilarity(vector, chunk.vector);
          if (!best || similarity > best.similarity) best = { ...chunk, similarity };
        }
        if (!best || best.similarity < semantic.minSimilarity || best.similarity <= (cosines.get(row.id) ?? -1)) continue;
        cosines.set(row.id, best.similarity);
        snippets.set(row.id, row.body.slice(best.start, best.end));
        keep(row);
      }
    }
  }
  if (cosines.size > 0) {
    lists.push({ name: 'semantic', entries: rankDesc([...cosines].map(([id, score]) => ({ id, score }))), weight: weights.semantic });
  }

  // Рука включается, только если у проекта вообще есть подписанные рёбра:
  // иначе это лишний проход, который ничего не может найти по определению.
  const coverage = graphSearch ? await edgeCoverage(db, { projectId }) : { share: 0 };
  if (graphSearch && coverage.share > 0 && lists.length > 0) {
    const seedCap = Math.max(1, Number(graphLimits.seeds) || 8);
    const seeds = [];
    for (const list of lists) {
      for (const entry of list.entries.slice(0, 3)) {
        if (seeds.length >= seedCap) break;
        if (!seeds.includes(entry.id)) seeds.push(entry.id);
      }
      if (seeds.length >= seedCap) break;
    }
    const expanded = await expandByGraph(db, {
      seeds,
      depth: Math.max(1, Number(graphLimits.depth) || 2),
      limit: Math.max(1, Number(graphLimits.limit) || 50),
      origins: Array.isArray(graphLimits.origins) ? graphLimits.origins : ['curated'],
    });
    if (expanded.length > 0) {
      const graphFilter = filters({ projectId, sessionId, kinds, includeInactive, identity, suppressed });
      const marks = expanded.map(() => '?').join(', ');
      const graphRows = await db.prepare(`SELECT m.* FROM memories m WHERE m.id IN (${marks}) AND ${graphFilter.sql}`)
        .all(...expanded.map((entry) => entry.id), ...graphFilter.params);
      const hopById = new Map(expanded.map((entry) => [entry.id, entry.hop]));
      for (const row of graphRows) keep(row);
      const entries = graphRows.map((row) => ({ id: row.id, score: 1 / (hopById.get(row.id) || 1) }));
      if (entries.length > 0) {
        lists.push({ name: 'graph', entries: rankDesc(entries), weight: weights.graph });
      }
    }
  }

  if (rows.size === 0) return [];

  const fused = fuseRanks(lists);
  const now = Date.now();
  const scored = [];
  for (const [id, entry] of fused) {
    const row = rows.get(id);
    if (!row) continue;
    // A memory that looks like an injected instruction is not served by search
    // unless the caller asks for it: the session-start path already hides these,
    // and a search that returns them turns "flagged" into a decoration.
    if (!includeSuspicious && row.suspicious) continue;
    const memory = rowToMemory(row);
    const score = scoreMemory({
      relevance: entry.relevance,
      importance: memory.importance,
      lastUsedAt: memory.lastUsedAt,
      createdAt: memory.createdAt,
      scope: memory.scope,
      now,
      halfLifeDays,
    });
    scored.push({
      memory,
      score,
      relevance: Number(entry.relevance.toFixed(4)),
      cosine: Number((cosines.get(id) || 0).toFixed(4)),
      wording: Number((lexicalScores.get(id) ?? 0).toFixed(4)),
      identifier: identifierHits.has(id),
      hasPath: IDENTIFIER_PATH_RE.test(memory.body || ''),
      recency: recencyScore(memory.lastUsedAt || memory.createdAt, now, halfLifeDays),
      support: 0,
      snippet: snippets.get(id) || null,
    });
  }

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

  // Переранжирование стоит между слиянием и выбором: оно видит уже найденное
  // и меняет только порядок, поэтому провал провайдера не теряет результаты.
  let ordered = scored;
  if (rerank && rerank.provider && rerank.provider !== 'none') {
    try {
      ordered = await rerankHits(scored, { query: text, ...rerank });
    } catch {
      ordered = scored;
    }
  }

  const byAgreement = [...ordered].sort((left, right) => right.relevance - left.relevance);
  let selected = diversifySelection
    ? diversify(byAgreement, { ...diversifySelection, limit: maxResults })
    : byAgreement.slice(0, maxResults);
  if (cosines.size > 0) {
    let leader = null;
    for (const [id, value] of cosines) if (!leader || value > leader.value) leader = { id, value };
    if (leader && !selected.some((entry) => entry.memory.id === leader.id)) {
      const candidate = scored.find((entry) => entry.memory.id === leader.id);
      if (candidate) selected = [...selected.slice(0, Math.max(0, maxResults - 1)), candidate];
    }
  }
  selected.sort(compareMatch);
  return selected;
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
  const filter = filters({ projectId, sessionId, includeInactive: false, identity, suppressed: await chainedSuppressions(db) });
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
