/**
 * Предложения связей из общих сущностей — без модели.
 * Сущность берётся из тегов `entity:*`, которые пишет извлечение фактов;
 * сама по себе она ничего не утверждает, поэтому результат — только предложения.
 */
import { isUsableEntity } from './facts.mjs';

const ENTITY_PREFIX = 'entity:';

export async function suggestLinksFromEntities(db, {
  projectId = null,
  maxPerEntity = 6,
  maxGroupSize = 12,
  limit = 500,
  actor = 'agent',
} = {}) {
  const rows = projectId
    ? await db.prepare("SELECT id, project_id, title, tags, importance FROM memories WHERE status = 'active' AND project_id = ?").all(projectId)
    : await db.prepare("SELECT id, project_id, title, tags, importance FROM memories WHERE status = 'active'").all();

  const byEntity = new Map();
  for (const row of rows) {
    for (const tag of parseTags(row.tags)) {
      if (!tag.startsWith(ENTITY_PREFIX)) continue;
      const name = tag.slice(ENTITY_PREFIX.length).trim();
      if (!name || !isUsableEntity(name)) continue;
      if (!byEntity.has(name)) byEntity.set(name, []);
      byEntity.get(name).push(row);
    }
  }

  const existing = await existingPairs(db);
  const summary = { entities: 0, proposed: 0, skipped: 0, written: [] };

  for (const [name, members] of byEntity) {
    if (members.length < 2) continue;
    if (members.length > maxGroupSize) {
      // Сущность встречается почти везде и связывает всё со всем: это не связь, а шум.
      summary.skipped += 1;
      continue;
    }
    summary.entities += 1;
    const ordered = [...members].sort((left, right) => Number(right.importance) - Number(left.importance));
    let made = 0;
    for (let i = 0; i < ordered.length && made < maxPerEntity; i += 1) {
      for (let j = i + 1; j < ordered.length && made < maxPerEntity; j += 1) {
        const src = ordered[i].id;
        const dst = ordered[j].id;
        const key = pairKey(src, dst);
        if (existing.has(key)) continue;
        existing.add(key);
        summary.written.push({ src, dst, note: `shared entity: ${name}` });
        summary.proposed += 1;
        made += 1;
        if (summary.written.length >= limit) return summary;
      }
    }
  }

  return summary;
}

/** Записывает найденные пары предложениями; в граф они не попадут без подписи. */
export async function writeSuggestions(db, suggestions, { actor = 'agent' } = {}) {
  const { proposeEdge } = await import('./links.mjs');
  let written = 0;
  for (const edge of suggestions.written) {
    await proposeEdge(db, { src: edge.src, dst: edge.dst, note: edge.note, by: actor });
    written += 1;
  }
  return written;
}

function parseTags(value) {
  if (Array.isArray(value)) return value.map(String);
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

async function existingPairs(db) {
  const rows = await db.prepare('SELECT src, dst FROM links').all();
  const set = new Set();
  for (const row of rows) {
    set.add(pairKey(row.src, row.dst));
    set.add(pairKey(row.dst, row.src));
  }
  return set;
}

function pairKey(left, right) {
  return left < right ? `${left}|${right}` : `${right}|${left}`;
}
