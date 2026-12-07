function safeJson(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

const DIFF_FIELDS = [
  'title',
  // Тело в журнале не копируется; правку видно по хешу и длине.
  'bodySha',
  'bodyLen',
  'kind',
  'importance',
  'confidence',
  'status',
  'pinned',
  'key',
  'trust',
  'protected',
  'tags',
  'expiresAt',
  'validTo',
  'lastUsedAt',
  'useCount',
  'successCount',
  'failureCount',
  'lastOutcomeAt',
];

function changes(before, after) {
  if (!before && !after) return [];
  const fields = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const result = [];
  for (const field of DIFF_FIELDS) {
    if (!fields.has(field)) continue;
    const left = before?.[field] ?? null;
    const right = after?.[field] ?? null;
    if (JSON.stringify(left) === JSON.stringify(right)) continue;
    result.push({ field, before: left, after: right });
  }
  return result;
}

export async function memoryHistory(db, {
  id = null,
  limit = 50,
  since = null,
} = {}) {
  const where = [];
  const params = [];
  if (id) {
    where.push('memory_id = ?');
    params.push(id);
  }
  if (since) {
    where.push('ts >= ?');
    params.push(since);
  }

  const rows = await db.prepare(`SELECT * FROM events
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY seq DESC
    LIMIT ?`).all(...params, Math.min(500, Math.max(1, Number(limit) || 50)));

  return rows.map((row) => {
    const before = safeJson(row.before_json, null);
    const after = safeJson(row.after_json, null);
    return {
      seq: row.seq,
      memoryId: row.memory_id,
      action: row.action,
      actor: row.actor,
      ts: row.ts,
      before,
      after,
      changes: changes(before, after),
    };
  });
}
