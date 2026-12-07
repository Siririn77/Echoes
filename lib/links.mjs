import { nowIso } from './db.mjs';

/**
 * Рёбра с происхождением. Обход графа читает только `curated`: ребро,
 * которое никто не подписал, для поиска не существует.
 */
export const EDGE_ORIGINS = Object.freeze(['curated', 'proposed', 'rejected', 'heuristic']);

/**
 * Ручное ребро: сразу курируемое, но только с обоснованием.
 * Без причины это не знание о связях, а догадка с датой.
 */
export async function curateEdge(db, { src, dst, relation = 'relates_to', note, confidence = 1, by = 'user' } = {}) {
  assertEnds(src, dst);
  const reason = String(note ?? '').trim();
  if (reason.length < 8) throw new Error('a curated edge requires a note explaining the link');
  await ensureLink(db, { src, dst, relation });
  await putMeta(db, { src, dst, relation, origin: 'curated', confidence, note: reason, createdBy: by, decidedBy: by });
  return { src, dst, relation, origin: 'curated' };
}

/**
 * Предложение связи: хранится, но в поиск не идёт.
 * Отдельный ящик для всего, что нашла машина, чтобы курируемый граф оставался чистым.
 */
export async function proposeEdge(db, { src, dst, relation = 'relates_to', note = '', confidence = 0.5, by = 'agent' } = {}) {
  assertEnds(src, dst);
  await ensureLink(db, { src, dst, relation });
  await putMeta(db, { src, dst, relation, origin: 'proposed', confidence, note, createdBy: by, decidedBy: null });
  return { src, dst, relation, origin: 'proposed' };
}

/**
 * Подпись человека под предложением: предложение становится курируемым ребром.
 * Обоснование берётся из предложения; без него подписать нельзя.
 */
export async function acceptEdge(db, { src, dst, relation = 'relates_to', by = 'user' } = {}) {
  const meta = await readMeta(db, { src, dst, relation });
  if (!meta) throw new Error('no proposed edge to accept');
  const reason = String(meta.note ?? '').trim();
  if (reason.length < 8) throw new Error('the proposal carries no note, so it cannot be accepted');
  await putMeta(db, {
    src, dst, relation,
    origin: 'curated',
    confidence: Math.max(Number(meta.confidence) || 0.5, 0.8),
    note: reason,
    createdBy: meta.created_by || 'agent',
    decidedBy: by,
  });
  return { src, dst, relation, origin: 'curated', note: reason };
}

export async function rejectEdge(db, { src, dst, relation = 'relates_to', by = 'user' } = {}) {
  const meta = await readMeta(db, { src, dst, relation });
  if (!meta) throw new Error('no proposed edge to reject');
  await putMeta(db, {
    src, dst, relation,
    origin: 'rejected',
    confidence: 0,
    note: meta.note || '',
    createdBy: meta.created_by || 'agent',
    decidedBy: by,
  });
  return { src, dst, relation, origin: 'rejected' };
}

/**
 * Сколько предложений ждёт подписи. Ноль — это ответ, а не отсутствие ответа.
 */
export async function countProposed(db, { projectId = null } = {}) {
  const rows = projectId
    ? await db.prepare(`SELECT COUNT(*) AS c FROM link_meta lm
        JOIN memories m ON m.id = lm.src
        WHERE lm.origin = 'proposed' AND m.project_id = ?`).get(projectId)
    : await db.prepare("SELECT COUNT(*) AS c FROM link_meta WHERE origin = 'proposed'").get();
  return Number(rows?.c) || 0;
}

export async function listEdges(db, { origin = null, limit = 50 } = {}) {
  const rows = origin
    ? await db.prepare(`SELECT * FROM link_meta WHERE origin = ? ORDER BY created_at DESC LIMIT ?`).all(origin, limit)
    : await db.prepare('SELECT * FROM link_meta ORDER BY created_at DESC LIMIT ?').all(limit);
  return rows.map((row) => ({
    src: row.src,
    dst: row.dst,
    relation: row.relation,
    origin: row.origin,
    confidence: Number(row.confidence),
    note: row.note,
    createdBy: row.created_by,
    decidedBy: row.decided_by,
  }));
}

/**
 * Доля памятей проекта, у которых есть хотя бы одно курируемое ребро.
 * Ниже порога граф не может ничего принести — и об этом надо сказать, а не молча искать.
 */
export async function edgeCoverage(db, { projectId = null } = {}) {
  const scope = projectId ? 'AND m.scope = ?' : '';
  const params = projectId ? [`project:${projectId}`] : [];
  const total = await db.prepare(`SELECT COUNT(*) AS c FROM memories m WHERE m.status = 'active' ${scope}`).get(...params);
  const covered = await db.prepare(`SELECT COUNT(DISTINCT m.id) AS c FROM memories m
    JOIN link_meta lm ON lm.origin = 'curated' AND (lm.src = m.id OR lm.dst = m.id)
    WHERE m.status = 'active' ${scope}`).get(...params);
  const totalCount = Number(total?.c) || 0;
  const coveredCount = Number(covered?.c) || 0;
  return { total: totalCount, covered: coveredCount, share: totalCount ? coveredCount / totalCount : 0 };
}

async function ensureLink(db, { src, dst, relation }) {
  const exists = await db.prepare('SELECT 1 AS ok FROM links WHERE src = ? AND dst = ? AND relation = ?').get(src, dst, relation);
  if (exists) return;
  await db.prepare('INSERT INTO links (src, dst, relation, created_at) VALUES (?, ?, ?, ?)')
    .run(src, dst, relation, nowIso());
}

async function readMeta(db, { src, dst, relation }) {
  return db.prepare('SELECT * FROM link_meta WHERE src = ? AND dst = ? AND relation = ?').get(src, dst, relation) || null;
}

async function putMeta(db, { src, dst, relation, origin, confidence, note, createdBy, decidedBy }) {
  if (!EDGE_ORIGINS.includes(origin)) throw new Error(`unknown edge origin: ${origin}`);
  const now = nowIso();
  const existing = await readMeta(db, { src, dst, relation });
  if (existing) {
    await db.prepare(`UPDATE link_meta SET origin = ?, confidence = ?, note = ?, created_by = ?,
        decided_by = ?, decided_at = ? WHERE src = ? AND dst = ? AND relation = ?`)
      .run(origin, confidence, note || null, createdBy || null, decidedBy || null, decidedBy ? now : null, src, dst, relation);
    return;
  }
  await db.prepare(`INSERT INTO link_meta (src, dst, relation, origin, confidence, note, created_by, decided_by, decided_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(src, dst, relation, origin, confidence, note || null, createdBy || null, decidedBy || null, decidedBy ? now : null, now);
}

function assertEnds(src, dst) {
  if (!src || !dst) throw new Error('an edge needs both ends');
  if (src === dst) throw new Error('an edge cannot point at itself');
}
