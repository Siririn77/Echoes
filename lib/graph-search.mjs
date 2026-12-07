/**
 * Обход графа памяти в ширину: от верхних найденных памятей к их соседям.
 * Возвращает только новых кандидатов, без семян, с номером шага.
 */
export async function expandByGraph(db, { seeds = [], depth = 2, limit = 50 } = {}) {
  const start = [...new Set(seeds.filter(Boolean))];
  if (start.length === 0 || depth <= 0 || limit <= 0) return [];

  const visited = new Set(start);
  const found = new Map();
  let frontier = start;

  for (let hop = 1; hop <= depth && frontier.length > 0; hop += 1) {
    const neighbours = await neighboursOf(db, frontier);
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

async function neighboursOf(db, ids) {
  const marks = ids.map(() => '?').join(', ');
  const rows = await db.prepare(`SELECT src, dst FROM links WHERE src IN (${marks}) OR dst IN (${marks})`)
    .all(...ids, ...ids);
  const out = [];
  for (const row of rows) {
    out.push(row.src, row.dst);
  }
  return out;
}
