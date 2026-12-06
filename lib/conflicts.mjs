import { activeWhere } from './store.mjs';
import { visibilityWhere } from './workspace.mjs';
import { diceCoefficient, gramSet, hasNegation } from './text.mjs';

function scopeFilter({ projectId, sessionId }) {
  const parts = ["m.scope = 'global'"];
  const params = [];
  if (projectId) {
    parts.push('m.scope = ?');
    params.push(`project:${projectId}`);
  }
  if (sessionId) {
    parts.push('m.scope = ?');
    params.push(`session:${sessionId}`);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

function pairView(left, right, similarity) {
  return {
    a: { id: left.id, title: left.title, scope: left.scope, updatedAt: left.updatedAt },
    b: { id: right.id, title: right.title, scope: right.scope, updatedAt: right.updatedAt },
    similarity: Number(similarity.toFixed(3)),
  };
}

export async function findConflictPairs(db, {
  projectId,
  sessionId,
  identity = null,
  limit = 50,
  scanLimit = 300,
  threshold = 0.55,
} = {}) {
  const active = activeWhere('m');
  const scope = scopeFilter({ projectId, sessionId });
  const visible = visibilityWhere(identity, 'm');
  const rows = await db.prepare(`SELECT m.id, m.title, m.body, m.scope, m.importance, m.updated_at
    FROM memories m
    WHERE m.suspicious = 0 AND ${active.sql}
      AND (m.slot_key IS NULL OR m.slot_key <> 'session.handoff')
      AND ${scope.sql}${visible.sql ? ` AND ${visible.sql}` : ''}
    ORDER BY m.importance DESC, m.updated_at DESC
    LIMIT ?`).all(...active.params, ...scope.params, ...visible.params, Math.min(1000, Math.max(20, Number(scanLimit) || 300)));

  const items = rows.map((row) => {
    const text = `${row.title}\n${row.body}`;
    return {
      id: row.id,
      title: row.title,
      scope: row.scope,
      updatedAt: row.updated_at,
      polarity: hasNegation(text),
      grams: gramSet(text),
    };
  });

  const pairs = [];
  const max = Math.min(200, Math.max(1, Number(limit) || 50));
  for (let left = 0; left < items.length; left += 1) {
    for (let right = left + 1; right < items.length; right += 1) {
      if (items[left].polarity === items[right].polarity) continue;
      const similarity = diceCoefficient(items[left].grams, items[right].grams);
      if (similarity < threshold) continue;
      pairs.push(pairView(items[left], items[right], similarity));
      if (pairs.length >= max) return pairs;
    }
  }
  return pairs;
}

export async function findConflictLinks(db, { limit = 50, identity = null } = {}) {
  const visibleA = visibilityWhere(identity, 'a');
  const visibleB = visibilityWhere(identity, 'b');
  const filterA = visibleA.sql ? ` AND ${visibleA.sql}` : '';
  const filterB = visibleB.sql ? ` AND ${visibleB.sql}` : '';
  const rows = await db.prepare(`SELECT l.src, l.dst, l.relation, l.created_at,
      a.title AS src_title, a.scope AS src_scope, a.status AS src_status,
      b.title AS dst_title, b.scope AS dst_scope, b.status AS dst_status
    FROM links l
    LEFT JOIN memories a ON a.id = l.src
    LEFT JOIN memories b ON b.id = l.dst
    WHERE l.relation = 'contradicts'${filterA}${filterB}
    ORDER BY l.created_at DESC
    LIMIT ?`).all(...visibleA.params, ...visibleB.params, Math.min(200, Math.max(1, Number(limit) || 50)));

  return rows.map((row) => ({
    src: row.src,
    dst: row.dst,
    srcTitle: row.src_title,
    srcScope: row.src_scope,
    srcStatus: row.src_status,
    dstTitle: row.dst_title,
    dstScope: row.dst_scope,
    dstStatus: row.dst_status,
    createdAt: row.created_at,
  }));
}

export async function conflictReport(db, {
  projectId,
  sessionId,
  identity = null,
  limit = 50,
  scanLimit = 300,
  threshold = 0.55,
} = {}) {
  const [explicit, possible] = await Promise.all([
    findConflictLinks(db, { limit, identity }),
    findConflictPairs(db, { projectId, sessionId, identity, limit, scanLimit, threshold }),
  ]);

  const linked = new Set();
  for (const pair of explicit) {
    linked.add(`${pair.src}|${pair.dst}`);
    linked.add(`${pair.dst}|${pair.src}`);
  }
  const unresolved = possible.filter((pair) => !linked.has(`${pair.a.id}|${pair.b.id}`));

  return {
    explicit,
    possible: unresolved,
    counts: {
      explicit: explicit.length,
      possible: unresolved.length,
    },
  };
}
