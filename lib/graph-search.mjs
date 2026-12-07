/**
 * Обход графа памяти в ширину: от верхних найденных памятей к их соседям.
 * Возвращает только новых кандидатов, без семян, с номером шага.
 */
export async function expandByGraph(db, { seeds = [], depth = 2, limit = 50, origins = ['curated'] } = {}) {
  const start = [...new Set(seeds.filter(Boolean))];
  if (start.length === 0 || depth <= 0 || limit <= 0) return [];

  const visited = new Set(start);
  const found = new Map();
  let frontier = start;

  for (let hop = 1; hop <= depth && frontier.length > 0; hop += 1) {
    const neighbours = await neighboursOf(db, frontier, origins);
    const next = [];
    for (const id of neighbours) {
      if (visited.has(id)) continue;
      visited.add(id);
      found.set(id, hop);
      next.push(id);
      if (found.size >= limit) break;
    }
    if (found.size >= limit) break;
    frontier = next;
  }

  return [...found].map(([id, hop]) => ({ id, hop }));
}

// Только подписанные рёбра: связь без записи в link_meta для поиска не существует,
// поэтому «сначала предложение, потом подпись» обеспечивается запросом, а не дисциплиной.
async function neighboursOf(db, ids, origins) {
  const marks = ids.map(() => '?').join(', ');
  const allowed = origins.map(() => '?').join(', ');
  const rows = await db.prepare(`SELECT l.src, l.dst FROM links l
      JOIN link_meta m ON m.src = l.src AND m.dst = l.dst AND m.relation = l.relation
      WHERE m.origin IN (${allowed}) AND (l.src IN (${marks}) OR l.dst IN (${marks}))`)
    .all(...origins, ...ids, ...ids);
  const out = [];
  for (const row of rows) {
    out.push(row.src, row.dst);
  }
  return out;
}
