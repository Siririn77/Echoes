import { nowIso, newMemoryId } from './db.mjs';
import { resolveScope, MEMORY_KINDS, MEMORY_STATUSES, LINK_RELATIONS } from './scope.mjs';
import { redactSecrets, normalizeTitle, contentHash } from './sanitize.mjs';
import { detectSuspicious, normalizeKey, gramSet, diceCoefficient, hasNegation } from './text.mjs';

const TRUST_LEVELS = ['user', 'agent', 'auto', 'import'];

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function safeJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizeTrust(value) {
  const trust = value || 'agent';
  if (!TRUST_LEVELS.includes(trust)) throw new Error(`unknown trust: ${trust}`);
  return trust;
}

function expiresAtFrom(input = {}) {
  if (input.expiresAt) return input.expiresAt;
  const days = Number(input.ttlDays ?? input.ttl_days);
  if (Number.isFinite(days) && days > 0) return new Date(Date.now() + days * 86400000).toISOString();
  const hours = Number(input.ttlHours ?? input.ttl_hours);
  if (Number.isFinite(hours) && hours > 0) return new Date(Date.now() + hours * 3600000).toISOString();
  return null;
}

export function activeWhere(alias = '', now = nowIso()) {
  const prefix = alias ? `${alias}.` : '';
  return {
    sql: `${prefix}status = 'active' AND (${prefix}expires_at IS NULL OR ${prefix}expires_at > ?)`,
    params: [now],
  };
}

function scopeWhere({ projectId, sessionId }, alias = '') {
  const prefix = alias ? `${alias}.` : '';
  const parts = [`${prefix}scope = 'global'`];
  const params = [];
  if (projectId) {
    parts.push(`${prefix}scope = ?`);
    params.push(`project:${projectId}`);
  }
  if (sessionId) {
    parts.push(`${prefix}scope = ?`);
    params.push(`session:${sessionId}`);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

export function rowToMemory(row) {
  if (!row) return null;
  return {
    id: row.id,
    scope: row.scope,
    projectId: row.project_id,
    sessionId: row.session_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    importance: row.importance,
    confidence: row.confidence,
    status: row.status,
    pinned: Boolean(row.pinned),
    tags: safeJson(row.tags, []),
    meta: safeJson(row.meta, {}),
    contentHash: row.content_hash,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
    source: {
      session: row.source_session,
      turn: row.source_turn,
      path: row.source_path,
      agent: row.source_agent,
    },
    key: row.key,
    trust: row.trust,
    suspicious: Boolean(row.suspicious),
    expiresAt: row.expires_at,
    injectedCount: row.injected_count,
    expandedCount: row.expanded_count,
  };
}

function logEvent(db, memoryId, action, before, after, actor = 'agent') {
  db.prepare('INSERT INTO events(memory_id, action, before_json, after_json, actor, ts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      memoryId,
      action,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      actor,
      nowIso(),
    );
}

export function findConflicts(db, {
  title = '',
  body = '',
  projectId,
  sessionId,
  excludeId = null,
  limit = 500,
} = {}) {
  const text = `${title}\n${body}`.trim();
  if (!text) return [];
  const grams = gramSet(text);
  if (grams.size === 0) return [];
  const polarity = hasNegation(text);
  const active = activeWhere('m');
  const scope = scopeWhere({ projectId, sessionId }, 'm');
  const rows = db.prepare(`SELECT m.* FROM memories m
    WHERE m.suspicious = 0 AND ${active.sql} AND ${scope.sql}
    ORDER BY m.importance DESC LIMIT ?`)
    .all(...active.params, ...scope.params, limit);

  const warnings = [];
  for (const row of rows) {
    if (row.id === excludeId) continue;
    if (hasNegation(`${row.title}\n${row.body}`) === polarity) continue;
    const similarity = diceCoefficient(grams, gramSet(`${row.title}\n${row.body}`));
    if (similarity < 0.3) continue;
    warnings.push({
      type: 'possible_conflict',
      id: row.id,
      title: row.title,
      similarity: Number(similarity.toFixed(3)),
    });
    if (warnings.length >= 3) break;
  }
  return warnings;
}

export function addMemory(db, input = {}) {
  const body = redactSecrets(String(input.body ?? input.content ?? '').trim());
  if (!body) throw new Error('memory body is required');
  const kind = input.kind || 'fact';
  if (!MEMORY_KINDS.includes(kind)) throw new Error(`unknown kind: ${kind}`);
  const key = normalizeKey(input.key);
  const trust = normalizeTrust(input.trust);
  const { scope, projectId, sessionId } = resolveScope(input.scope || 'project', input);
  const title = normalizeTitle(input.title || body);
  const hash = contentHash(title, body);
  const suspicious = detectSuspicious(`${title}\n${body}`) ? 1 : 0;
  const expiresAt = expiresAtFrom(input);
  const importance = clamp(Number(input.importance ?? 0.5), 0, 1);
  const confidence = clamp(Number(input.confidence ?? 0.8), 0, 1);
  const tags = JSON.stringify(Array.isArray(input.tags) ? input.tags.map(String) : []);
  const actor = input.actor || 'agent';
  const now = nowIso();

  if (key) {
    const slot = db.prepare("SELECT * FROM memories WHERE scope = ? AND key = ? AND status = 'active' LIMIT 1")
      .get(scope, key);
    if (slot) {
      if (slot.content_hash === hash) {
        return { memory: rowToMemory(slot), deduplicated: true, replaced: null, warnings: [] };
      }
      const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : slot.pinned;
      db.prepare(`UPDATE memories SET title = ?, body = ?, kind = ?, importance = ?, confidence = ?,
          tags = ?, pinned = ?, content_hash = ?, suspicious = ?, expires_at = ?, trust = ?, updated_at = ?,
          source_session = ?, source_turn = ?, source_path = ?, source_agent = ?
        WHERE id = ?`)
        .run(
          title, body, kind, importance, confidence, tags, pinned,
          hash, suspicious, expiresAt, trust, now,
          input.source?.session ?? null, input.source?.turn ?? null, input.source?.path ?? null,
          input.source?.agent ?? null, slot.id,
        );
      const memory = rowToMemory(db.prepare('SELECT * FROM memories WHERE id = ?').get(slot.id));
      logEvent(db, slot.id, 'update', rowToMemory(slot), memory, actor);
      return {
        memory,
        deduplicated: false,
        replaced: slot.id,
        warnings: findConflicts(db, { title, body, projectId, sessionId, excludeId: slot.id }),
      };
    }
  }

  const existing = db.prepare("SELECT * FROM memories WHERE content_hash = ? AND scope = ? AND status = 'active' LIMIT 1")
    .get(hash, scope);
  if (existing) {
    return { memory: rowToMemory(existing), deduplicated: true, replaced: null, warnings: [] };
  }

  const id = newMemoryId();
  db.prepare(`INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body,
      importance, confidence, status, pinned, tags, meta, content_hash,
      valid_from, valid_to, created_at, updated_at, last_used_at, use_count,
      source_session, source_turn, source_path, key, trust, suspicious, expires_at,
      injected_count, expanded_count, source_agent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '{}', ?, ?, NULL, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`)
    .run(
      id, scope, projectId, sessionId, kind, title, body,
      importance, confidence, input.pinned ? 1 : 0, tags, hash,
      now, now, now,
      input.source?.session ?? null, input.source?.turn ?? null, input.source?.path ?? null,
      key, trust, suspicious, expiresAt, input.source?.agent ?? null,
    );

  const memory = rowToMemory(db.prepare('SELECT * FROM memories WHERE id = ?').get(id));
  logEvent(db, id, 'add', null, memory, actor);
  return {
    memory,
    deduplicated: false,
    replaced: null,
    warnings: findConflicts(db, { title, body, projectId, sessionId, excludeId: id }),
  };
}

export function updateMemory(db, id, patch = {}, { supersedes = [], actor = 'agent' } = {}) {
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) throw new Error(`memory not found: ${id}`);
  const before = rowToMemory(row);

  const next = {
    title: row.title,
    body: row.body,
    kind: row.kind,
    importance: row.importance,
    confidence: row.confidence,
    tags: row.tags,
    pinned: row.pinned,
    status: row.status,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    key: row.key,
    expiresAt: row.expires_at,
    suspicious: row.suspicious,
  };

  if (patch.title !== undefined) next.title = normalizeTitle(patch.title);
  if (patch.body !== undefined || patch.content !== undefined) {
    next.body = redactSecrets(String(patch.body ?? patch.content).trim());
  }
  if (patch.kind !== undefined) {
    if (!MEMORY_KINDS.includes(patch.kind)) throw new Error(`unknown kind: ${patch.kind}`);
    next.kind = patch.kind;
  }
  if (patch.importance !== undefined) next.importance = clamp(Number(patch.importance), 0, 1);
  if (patch.confidence !== undefined) next.confidence = clamp(Number(patch.confidence), 0, 1);
  if (patch.tags !== undefined) {
    next.tags = JSON.stringify(Array.isArray(patch.tags) ? patch.tags.map(String) : []);
  }
  if (patch.pinned !== undefined) next.pinned = patch.pinned ? 1 : 0;
  if (patch.status !== undefined) {
    if (!MEMORY_STATUSES.includes(patch.status)) throw new Error(`unknown status: ${patch.status}`);
    next.status = patch.status;
  }
  if (patch.validFrom !== undefined) next.validFrom = patch.validFrom;
  if (patch.validTo !== undefined) next.validTo = patch.validTo;
  if ('key' in patch) next.key = patch.key === null || patch.key === '' ? null : normalizeKey(patch.key);
  if ('expiresAt' in patch) next.expiresAt = patch.expiresAt || null;
  else if (patch.ttlDays !== undefined || patch.ttl_days !== undefined) next.expiresAt = expiresAtFrom(patch);

  if (!next.body) throw new Error('memory body cannot be empty');
  if (!next.title) next.title = normalizeTitle(next.body);

  if (next.key) {
    const holder = db.prepare("SELECT id FROM memories WHERE scope = ? AND key = ? AND status = 'active' AND id != ?")
      .get(row.scope, next.key, id);
    if (holder) throw new Error(`key ${next.key} is already used by ${holder.id}; supersede it explicitly`);
  }

  next.suspicious = detectSuspicious(`${next.title}\n${next.body}`) ? 1 : 0;
  const hash = contentHash(next.title, next.body);
  const now = nowIso();

  const superseded = [];
  for (const oldId of supersedes) {
    if (oldId === id) continue;
    const old = db.prepare('SELECT * FROM memories WHERE id = ?').get(oldId);
    if (!old) continue;
    db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
      .run(now, now, oldId);
    superseded.push(oldId);
    logEvent(db, oldId, 'supersede', rowToMemory(old), { id: oldId, status: 'superseded', validTo: now }, actor);
  }

  db.prepare(`UPDATE memories SET title = ?, body = ?, kind = ?, importance = ?, confidence = ?,
      tags = ?, pinned = ?, status = ?, content_hash = ?, valid_from = ?, valid_to = ?, updated_at = ?,
      key = ?, suspicious = ?, expires_at = ?
    WHERE id = ?`)
    .run(
      next.title, next.body, next.kind, next.importance, next.confidence,
      next.tags, next.pinned, next.status, hash, next.validFrom, next.validTo, now,
      next.key, next.suspicious, next.expiresAt, id,
    );

  const memory = rowToMemory(db.prepare('SELECT * FROM memories WHERE id = ?').get(id));
  logEvent(db, id, 'update', before, memory, actor);

  const scopeInfo = resolveScope(row.scope, { projectId: row.project_id, sessionId: row.session_id });
  return {
    memory,
    superseded,
    warnings: findConflicts(db, {
      title: memory.title,
      body: memory.body,
      projectId: scopeInfo.projectId,
      sessionId: scopeInfo.sessionId,
      excludeId: id,
    }),
  };
}

export function deleteMemory(db, id, { hard = false, actor = 'agent' } = {}) {
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) throw new Error(`memory not found: ${id}`);
  const before = rowToMemory(row);

  if (hard) {
    db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    logEvent(db, id, 'delete_hard', before, null, actor);
    return { id, deleted: true, hard: true };
  }

  const now = nowIso();
  db.prepare("UPDATE memories SET status = 'deleted', valid_to = ?, updated_at = ? WHERE id = ?")
    .run(now, now, id);
  logEvent(db, id, 'delete', before, { id, status: 'deleted', validTo: now }, actor);
  return { id, deleted: true, hard: false };
}

export function getMemories(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const stmt = db.prepare('SELECT * FROM memories WHERE id = ?');
  return ids.map((id) => rowToMemory(stmt.get(id))).filter(Boolean);
}

export function listMemories(db, filter = {}) {
  const where = [];
  const params = [];

  if (filter.status && filter.status !== 'all') {
    where.push('status = ?');
    params.push(filter.status);
    if (filter.status === 'active') {
      where.push('(expires_at IS NULL OR expires_at > ?)');
      params.push(nowIso());
    }
  } else if (!filter.includeDeleted) {
    where.push("status != 'deleted'");
  }

  if (filter.scope) {
    const { scope } = resolveScope(filter.scope, filter);
    where.push('scope = ?');
    params.push(scope);
  } else if (filter.projectId || filter.sessionId) {
    const parts = ["scope = 'global'"];
    if (filter.projectId) {
      parts.push('scope = ?');
      params.push(`project:${filter.projectId}`);
    }
    if (filter.sessionId) {
      parts.push('scope = ?');
      params.push(`session:${filter.sessionId}`);
    }
    where.push(`(${parts.join(' OR ')})`);
  }

  if (filter.kind) {
    where.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter.key) {
    where.push('key = ?');
    params.push(filter.key);
  }

  const limit = clamp(Number(filter.limit ?? 50), 1, 10000);
  const offset = Math.max(0, Number(filter.offset ?? 0) || 0);
  const sql = `SELECT * FROM memories
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY pinned DESC, importance DESC, COALESCE(last_used_at, updated_at) DESC
    LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...params, limit, offset).map(rowToMemory);
}

export function linkMemories(db, src, dst, relation = 'relates_to') {
  if (!LINK_RELATIONS.includes(relation)) throw new Error(`unknown relation: ${relation}`);
  db.prepare('INSERT INTO links(src, dst, relation, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(src, dst, relation) DO NOTHING')
    .run(src, dst, relation, nowIso());
  return { src, dst, relation };
}

export function memoryStats(db) {
  const count = (sql, ...params) => Number(db.prepare(sql).get(...params).n);
  const byStatus = {};
  for (const status of MEMORY_STATUSES) {
    byStatus[status] = count('SELECT COUNT(*) AS n FROM memories WHERE status = ?', status);
  }
  const byTrust = {};
  for (const trust of TRUST_LEVELS) {
    byTrust[trust] = count('SELECT COUNT(*) AS n FROM memories WHERE trust = ?', trust);
  }
  const pageCount = Number(db.prepare('PRAGMA page_count').get().page_count);
  const pageSize = Number(db.prepare('PRAGMA page_size').get().page_size);
  return {
    total: count('SELECT COUNT(*) AS n FROM memories'),
    byStatus,
    byTrust,
    pinned: count("SELECT COUNT(*) AS n FROM memories WHERE pinned = 1 AND status = 'active'"),
    projects: count('SELECT COUNT(DISTINCT project_id) AS n FROM memories WHERE project_id IS NOT NULL'),
    keys: count("SELECT COUNT(DISTINCT key) AS n FROM memories WHERE key IS NOT NULL AND status = 'active'"),
    suspicious: count("SELECT COUNT(*) AS n FROM memories WHERE suspicious = 1 AND status = 'active'"),
    noisy: count("SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND injected_count >= 3 AND expanded_count = 0"),
    injectedTotal: Number(db.prepare('SELECT COALESCE(SUM(injected_count), 0) AS n FROM memories').get().n),
    expandedTotal: Number(db.prepare('SELECT COALESCE(SUM(expanded_count), 0) AS n FROM memories').get().n),
    episodes: count('SELECT COUNT(*) AS n FROM episodes'),
    rawEpisodes: count("SELECT COUNT(*) AS n FROM episodes WHERE status = 'raw'"),
    injections: count('SELECT COUNT(*) AS n FROM injections'),
    dbBytes: pageCount * pageSize,
  };
}

export function recordInjection(db, { sessionId = null, reason, ids = [], bytes = 0, promptHash = null } = {}) {
  db.prepare('INSERT INTO injections(session_id, reason, memory_ids, bytes, prompt_hash, ts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sessionId, reason, JSON.stringify(ids), bytes, promptHash, nowIso());
  if (ids.length > 0) {
    const bump = db.prepare('UPDATE memories SET injected_count = injected_count + 1 WHERE id = ?');
    for (const id of ids) bump.run(id);
  }
}

export function markUsed(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const stmt = db.prepare('UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?');
  const now = nowIso();
  let changed = 0;
  for (const id of ids) changed += Number(stmt.run(now, id).changes || 0);
  return changed;
}

export function markExpanded(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const stmt = db.prepare('UPDATE memories SET expanded_count = expanded_count + 1, last_used_at = ?, use_count = use_count + 1 WHERE id = ?');
  const now = nowIso();
  let changed = 0;
  for (const id of ids) changed += Number(stmt.run(now, id).changes || 0);
  return changed;
}

export function importMemory(db, record = {}) {
  const body = redactSecrets(String(record.body ?? record.content ?? '').trim());
  if (!body) throw new Error('memory body is required');
  const scopeInput = record.scope || 'project';
  const { scope, projectId, sessionId } = resolveScope(scopeInput, record);
  const title = normalizeTitle(record.title || body);
  const hash = contentHash(title, body);
  const name = normalizeKey(record.key);
  const trust = normalizeTrust(record.trust || 'import');
  const suspicious = detectSuspicious(`${title}\n${body}`) ? 1 : 0;
  const expiresAt = record.expiresAt || record.expires_at || expiresAtFrom(record);
  const now = nowIso();

  if (record.id) {
    const existingId = db.prepare('SELECT id FROM memories WHERE id = ?').get(record.id);
    if (existingId) return { id: existingId.id, imported: false };
  }
  const existing = db.prepare(
    "SELECT * FROM memories WHERE content_hash = ? AND scope = ? AND status = 'active' LIMIT 1",
  ).get(hash, scope);
  if (existing && !name) return { id: existing.id, imported: false };

  if (name) {
    const slot = db.prepare("SELECT id FROM memories WHERE scope = ? AND key = ? AND status = 'active'").get(scope, name);
    if (slot) {
      db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
        .run(now, now, slot.id);
    }
  }

  const id = record.id || newMemoryId();
  const createdAt = record.createdAt || record.created_at || now;
  const updatedAt = record.updatedAt || record.updated_at || createdAt;
  db.prepare(`INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body,
      importance, confidence, status, pinned, tags, meta, content_hash,
      valid_from, valid_to, created_at, updated_at, last_used_at, use_count,
      source_session, source_turn, source_path, key, trust, suspicious, expires_at,
      injected_count, expanded_count, source_agent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id, scope, projectId, sessionId,
      record.kind || 'fact', title, body,
      clamp(Number(record.importance ?? 0.5), 0, 1),
      clamp(Number(record.confidence ?? 0.8), 0, 1),
      record.status || 'active',
      record.pinned ? 1 : 0,
      JSON.stringify(Array.isArray(record.tags) ? record.tags.map(String) : []),
      JSON.stringify(record.meta && typeof record.meta === 'object' ? record.meta : {}),
      hash,
      record.validFrom || record.valid_from || null,
      record.validTo || record.valid_to || null,
      createdAt, updatedAt,
      record.lastUsedAt || record.last_used_at || null,
      Number(record.useCount ?? record.use_count ?? 0),
      record.source?.session ?? record.source_session ?? null,
      record.source?.turn ?? record.source_turn ?? null,
      record.source?.path ?? record.source_path ?? null,
      name, trust, suspicious, expiresAt,
      Number(record.injectedCount ?? record.injected_count ?? 0),
      Number(record.expandedCount ?? record.expanded_count ?? 0),
      record.source?.agent ?? record.source_agent ?? null,
    );
  logEvent(db, id, 'import', null, rowToMemory(db.prepare('SELECT * FROM memories WHERE id = ?').get(id)), 'import');
  return { id, imported: true };
}
