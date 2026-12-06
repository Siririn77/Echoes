import { activeWhere, scopeWhere } from './store.mjs';
import { visibilityWhere } from './workspace.mjs';

export const GRAPH_SUPPORT_RELATIONS = Object.freeze(['relates_to', 'derived_from', 'supersedes']);
export const GRAPH_MAX_PROBES = 80;
export const GRAPH_SUPPORT_CAP = 3;

function placeholders(values) {
  return values.map(() => '?').join(', ');
}

export async function graphSupport(db, {
  ids = [],
  projectId,
  sessionId,
  identity = null,
  relations = GRAPH_SUPPORT_RELATIONS,
  cap = GRAPH_SUPPORT_CAP,
} = {}) {
  const probes = [...new Set(ids.map(String).filter(Boolean))].slice(0, GRAPH_MAX_PROBES);
  if (probes.length === 0 || relations.length === 0) return new Map();

  const active = activeWhere('m');
  const scope = scopeWhere({ projectId, sessionId }, 'm');
  const visible = visibilityWhere(identity, 'm');
  const visibility = visible.sql ? ` AND ${visible.sql}` : '';
  const idList = placeholders(probes);
  const relationList = placeholders(relations);
  const confirmed = '(m.success_count > 0 OR m.pinned = 1 OR m.protected = 1)';
  const params = [...probes, ...relations, ...active.params, ...scope.params, ...visible.params];

  const outgoing = await db.prepare(`SELECT l.src AS id, COUNT(*) AS n
    FROM links l JOIN memories m ON m.id = l.dst
    WHERE l.src IN (${idList}) AND l.relation IN (${relationList})
      AND ${active.sql} AND ${scope.sql}${visibility} AND ${confirmed}
    GROUP BY l.src`).all(...params);

  const incoming = await db.prepare(`SELECT l.dst AS id, COUNT(*) AS n
    FROM links l JOIN memories m ON m.id = l.src
    WHERE l.dst IN (${idList}) AND l.relation IN (${relationList})
      AND ${active.sql} AND ${scope.sql}${visibility} AND ${confirmed}
    GROUP BY l.dst`).all(...params);

  const counts = new Map();
  for (const row of [...outgoing, ...incoming]) {
    counts.set(row.id, (counts.get(row.id) || 0) + Number(row.n || 0));
  }

  const support = new Map();
  const denominator = Math.max(1, Number(cap) || GRAPH_SUPPORT_CAP);
  for (const [id, count] of counts) {
    support.set(id, Math.min(1, count / denominator));
  }
  return support;
}
