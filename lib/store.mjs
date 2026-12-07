import { nowIso, newMemoryId } from './db.mjs';
import { resolveScope, MEMORY_KINDS, MEMORY_STATUSES, LINK_RELATIONS } from './scope.mjs';
import { redactSecrets, normalizeTitle, contentHash } from './sanitize.mjs';
import { detectSuspicious, normalizeKey, gramSet, diceCoefficient, hasNegation, deriveGist } from './text.mjs';
import { insertIgnoreSql } from './db/sql.mjs';
import { embedMemoryBestEffort } from './embeddings.mjs';
import { findNearDuplicate, dedupeConfig } from './dedupe.mjs';
import { loadConfig } from './config.mjs';
import {
  ownerFor,
  teamFor,
  normalizeVisibility,
  visibilityWhere,
  canWrite,
} from './workspace.mjs';

const TRUST_LEVELS = ['user', 'agent', 'auto', 'import'];
const BATCH_SIZE = 400;
const GIST_STORED_MAX = 240;

function chunks(values, size = BATCH_SIZE) {
  const unique = [...new Set(values.map(String))];
  const result = [];
  for (let index = 0; index < unique.length; index += size) {
    result.push(unique.slice(index, index + size));
  }
  return result;
}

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

// Потолок связей: узел не может обрасти десятками подписанных соседей, а один
// автор не может подписать больше N рёбер за окно — иначе граф превращается в шум.
async function assertLinkBudget(db, { src, dst, actor }) {
  const { loadConfig } = await import('./config.mjs');
  const limits = loadConfig().links || {};
  const maxDegree = Number(limits.maxDegree) || 8;
  for (const id of [src, dst]) {
    const row = await db.prepare("SELECT COUNT(*) AS c FROM link_meta WHERE origin = 'curated' AND (src = ? OR dst = ?)")
      .get(id, id);
    if (Number(row?.c) >= maxDegree) {
      throw new Error(`link budget: ${id} already has ${row.c} signed edges (limit ${maxDegree}); review them before adding more`);
    }
  }
  const windowMinutes = Number(limits.windowMinutes) || 10;
  const maxPerWindow = Number(limits.maxPerWindow) || 12;
  const cutoff = new Date(Date.now() - windowMinutes * 60000).toISOString();
  const recent = await db.prepare("SELECT COUNT(*) AS c FROM link_meta WHERE origin = 'curated' AND created_by = ? AND decided_at > ?")
    .get(actor, cutoff);
  if (Number(recent?.c) >= maxPerWindow) {
    throw new Error(`link budget: ${actor} signed ${recent.c} edges in the last ${windowMinutes} min (limit ${maxPerWindow}); wait or review the proposals`);
  }
}

function normalizeTrust(value) {
  const trust = value || 'agent';
  if (!TRUST_LEVELS.includes(trust)) throw new Error(`unknown trust: ${trust}`);
  return trust;
}

// Дата события приходит от модели и может быть мусором: неизвестное значение
// теряется молча в пользу момента записи, иначе память получит пустую дату.
function normalizeValidFrom(value, fallback) {
  if (!value) return fallback;
  const parsed = Date.parse(String(value));
  if (Number.isNaN(parsed)) return fallback;
  return new Date(parsed).toISOString();
}

export function normalizeGist(value, body) {
  if (value === null || value === false) return null;
  const explicit = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (explicit) {
    return explicit.length <= GIST_STORED_MAX ? explicit : `${explicit.slice(0, GIST_STORED_MAX - 1)}…`;
  }
  return deriveGist(body);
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

export function scopeWhere({ projectId, sessionId }, alias = '') {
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

// pg returns int8 (COUNT(*) and friends) as a string, and CockroachDB hands back
// BIGINT the same way. A count that arrives as '1' breaks strict comparisons and
// JSON consumers, so every numeric field is coerced at the row boundary.
function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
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
    gist: row.gist ?? null,
    owner: row.owner ?? 'local',
    teamId: row.team_id ?? null,
    visibility: row.visibility ?? 'private',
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
    useCount: num(row.use_count),
    source: {
      session: row.source_session,
      turn: row.source_turn,
      path: row.source_path,
      agent: row.source_agent,
    },
    key: row.slot_key ?? row.key ?? null,
    trust: row.trust,
    suspicious: Boolean(row.suspicious),
    expiresAt: row.expires_at,
    injectedCount: num(row.injected_count),
    expandedCount: num(row.expanded_count),
    protected: Boolean(row.protected),
    successCount: num(row.success_count),
    failureCount: num(row.failure_count),
    lastOutcomeAt: row.last_outcome_at,
  };
}

// Журнал хранит состояние, а не копию текста: тело уже лежит в memories,
// а вторая копия в events удваивала базу и ничего не добавляла к истории.
const EVENT_FIELDS = [
  'id', 'scope', 'projectId', 'sessionId', 'kind', 'title', 'status', 'importance',
  'confidence', 'pinned', 'tags', 'validFrom', 'validTo', 'updatedAt', 'updatedAt',
];

function compactSnapshot(memory) {
  if (!memory) return null;
  const out = {};
  for (const field of EVENT_FIELDS) {
    if (memory[field] !== undefined && memory[field] !== null) out[field] = memory[field];
  }
  const body = String(memory.body ?? '');
  out.bodyLen = body.length;
  out.bodySha = body ? contentHash(memory.title || '', body).slice(0, 16) : null;
  return out;
}

async function logEvent(db, memoryId, action, before, after, actor = 'agent') {
  await db.prepare('INSERT INTO events(memory_id, action, before_json, after_json, actor, ts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      memoryId,
      action,
      before ? JSON.stringify(compactSnapshot(before)) : null,
      after ? JSON.stringify(compactSnapshot(after)) : null,
      actor,
      nowIso(),
    );
}

export async function findConflicts(db, {
  title = '',
  body = '',
  projectId,
  sessionId,
  excludeId = null,
  identity = null,
  limit = 500,
} = {}) {
  const text = `${title}\n${body}`.trim();
  if (!text) return [];
  const grams = gramSet(text);
  if (grams.size === 0) return [];
  const polarity = hasNegation(text);
  const active = activeWhere('m');
  const scope = scopeWhere({ projectId, sessionId }, 'm');
  const visible = visibilityWhere(identity, 'm');
  const rows = await db.prepare(`SELECT m.* FROM memories m
    WHERE m.suspicious = 0 AND ${active.sql} AND ${scope.sql}${visible.sql ? ` AND ${visible.sql}` : ''}
    ORDER BY m.importance DESC LIMIT ?`)
    .all(...active.params, ...scope.params, ...visible.params, limit);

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

// Тело записи ограничено: память хранит вывод, а не стенограмму. Длинный
// разговор, положенный целиком, тянет за собой индекс по тройкам букв,
// который растёт от длины текста, а не от числа записей.
function bodyLimit() {
  const value = Number(loadConfig()?.limits?.maxBodyChars);
  return Number.isFinite(value) && value > 0 ? value : 20000;
}

function assertBodyFits(body, { allowLong }) {
  const limit = bodyLimit();
  if (body.length <= limit || allowLong) return body;
  throw new Error(
    `memory body is ${body.length} chars, limit is ${limit}. `
    + 'Distil it into facts or split it into parts; pass allowLong to store it whole.',
  );
}

export async function addMemory(db, input = {}) {
  const body = assertBodyFits(redactSecrets(String(input.body ?? input.content ?? '').trim()), input);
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
  const isProtected = input.protected !== undefined
    ? (input.protected ? 1 : 0)
    : (kind === 'constraint' ? 1 : 0);
  const tags = JSON.stringify(Array.isArray(input.tags) ? input.tags.map(String) : []);
  const actor = input.actor || 'agent';
  const gist = normalizeGist(input.gist, body);
  const identity = input.identity || null;
  if (identity && !canWrite(identity, null)) throw new Error('permission denied: reader role');
  const owner = ownerFor(identity, input.owner);
  const visibility = normalizeVisibility(input.visibility);
  const teamId = teamFor(identity, input.teamId) || null;
  if (visibility === 'shared' && !teamId) throw new Error('shared visibility requires a team workspace');
  const now = nowIso();
  const validFrom = normalizeValidFrom(input.validFrom, now);

  if (key) {
    const sharedSlot = key === 'project.map';
    const slot = await db.prepare(sharedSlot
      ? "SELECT * FROM memories WHERE scope = ? AND slot_key = ? AND status = 'active' LIMIT 1"
      : "SELECT * FROM memories WHERE scope = ? AND slot_key = ? AND owner = ? AND status = 'active' LIMIT 1")
      .get(...(sharedSlot ? [scope, key] : [scope, key, owner]));
    if (slot) {
      if (slot.content_hash === hash) {
        return { memory: rowToMemory(slot), deduplicated: true, replaced: null, warnings: [] };
      }
      const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : slot.pinned;
      const protectedValue = input.protected !== undefined
        ? (input.protected ? 1 : 0)
        : (slot.protected || kind === 'constraint' ? 1 : 0);
      const slotOwner = input.owner ? owner : (slot.owner ?? 'local');
      await db.prepare(`UPDATE memories SET title = ?, body = ?, gist = ?, owner = ?, team_id = ?, visibility = ?,
          kind = ?, importance = ?, confidence = ?,
          tags = ?, pinned = ?, protected = ?, content_hash = ?, suspicious = ?, expires_at = ?, trust = ?, updated_at = ?,
          source_session = ?, source_turn = ?, source_path = ?, source_agent = ?
        WHERE id = ?`)
        .run(
          title, body, gist, slotOwner, teamId, visibility, kind, importance, confidence, tags, pinned, protectedValue,
          hash, suspicious, expiresAt, trust, now,
          input.source?.session ?? null, input.source?.turn ?? null, input.source?.path ?? null,
          input.source?.agent ?? null, slot.id,
        );
      const memory = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(slot.id));
      await logEvent(db, slot.id, 'update', rowToMemory(slot), memory, actor);
      await embedMemoryBestEffort(db, memory);
      return {
        memory,
        deduplicated: false,
        replaced: slot.id,
        warnings: await findConflicts(db, { title, body, projectId, sessionId, excludeId: slot.id, identity }),
      };
    }
  }

  const visible = visibilityWhere(identity);
  const existing = await db.prepare(`SELECT * FROM memories
    WHERE content_hash = ? AND scope = ? AND status = 'active'${visible.sql ? ` AND ${visible.sql}` : ''}
    LIMIT 1`).get(hash, scope, ...visible.params);
  if (existing) {
    // An identical body is the same fact, not a new one. The earlier row wins on
    // identity, but a later write may carry a higher importance or a pin the
    // agent meant to apply — dropping those silently made "re-add to confirm"
    // a no-op that looked successful.
    const promoted = Math.max(Number(existing.importance || 0), importance);
    const mergedTags = [...new Set([
      ...safeJson(existing.tags, []),
      ...(Array.isArray(input.tags) ? input.tags.map(String) : []),
    ])];
    const pinned = input.pinned ? 1 : existing.pinned;
    const protectedFlag = isProtected ? 1 : existing.protected;
    if (promoted !== Number(existing.importance) || input.pinned || mergedTags.length !== safeJson(existing.tags, []).length) {
      await db.prepare('UPDATE memories SET importance = ?, tags = ?, pinned = ?, protected = ?, updated_at = ? WHERE id = ?')
        .run(promoted, JSON.stringify(mergedTags), pinned, protectedFlag, nowIso(), existing.id);
      await logEvent(db, existing.id, 'dedupe', rowToMemory(existing), {
        ...rowToMemory(existing),
        importance: promoted,
        pinned: Boolean(pinned),
      }, actor);
    }
    const refreshed = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(existing.id));
    return { memory: refreshed, deduplicated: true, replaced: null, warnings: [] };
  }

  const config = loadConfig();
  const dedupeSetting = input.dedupe;
  const dedupeMode = dedupeSetting === false
    ? 'off'
    : typeof dedupeSetting === 'string'
      ? dedupeSetting
      : dedupeSetting === true
        ? 'merge'
        : dedupeConfig(config).mode;
  const dedupeWarnings = [];
  if (dedupeMode !== 'off') {
    const near = await findNearDuplicate(db, {
      title,
      body,
      kind,
      scope,
      owner,
      identity,
      config,
      mode: dedupeMode,
    });
    if (near && dedupeMode === 'warn') {
      dedupeWarnings.push({
        type: 'near_duplicate',
        id: near.row.id,
        title: near.row.title,
        similarity: near.similarity,
      });
    } else if (near) {
      const keeper = near.row;
      const keeperMeta = safeJson(keeper.meta, {});
      const keeperTags = safeJson(keeper.tags, []);
      const mergedHashes = [...new Set([
        ...(Array.isArray(keeperMeta.mergedHashes) ? keeperMeta.mergedHashes : []),
        hash,
      ])].slice(-10);
      const mergedTags = [...new Set([
        ...keeperTags,
        ...(Array.isArray(input.tags) ? input.tags.map(String) : []),
      ])];
      await db.prepare('UPDATE memories SET importance = ?, tags = ?, meta = ?, updated_at = ? WHERE id = ?')
        .run(
          Math.max(Number(keeper.importance || 0), importance),
          JSON.stringify(mergedTags),
          JSON.stringify({ ...keeperMeta, mergedHashes }),
          nowIso(),
          keeper.id,
        );
      const merged = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(keeper.id));
      await logEvent(db, keeper.id, 'dedupe', rowToMemory(keeper), {
        ...merged,
        mergedHash: hash,
        mergedTitle: title,
        similarity: near.similarity,
      }, actor);
      return {
        memory: merged,
        deduplicated: true,
        mergedInto: keeper.id,
        similarity: near.similarity,
        replaced: null,
        warnings: [],
      };
    }
  }

  const id = newMemoryId();
  await db.prepare(`INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body, gist,
      owner, team_id, visibility,
      importance, confidence, status, pinned, tags, meta, content_hash,
      valid_from, valid_to, created_at, updated_at, last_used_at, use_count,
      source_session, source_turn, source_path, slot_key, trust, suspicious, expires_at,
      injected_count, expanded_count, source_agent, protected
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, '{}', ?, ?, NULL, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`)
    .run(
      id, scope, projectId, sessionId, kind, title, body, gist,
      owner, teamId, visibility,
      importance, confidence, input.pinned ? 1 : 0, tags, hash,
      validFrom, now, now,
      input.source?.session ?? null, input.source?.turn ?? null, input.source?.path ?? null,
      key, trust, suspicious, expiresAt, input.source?.agent ?? null, isProtected,
    );

  const memory = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(id));
  await logEvent(db, id, 'add', null, memory, actor);
  await embedMemoryBestEffort(db, memory);
  const conflictWarnings = await findConflicts(db, {
    title,
    body,
    projectId,
    sessionId,
    excludeId: id,
    identity,
  });
  return {
    memory,
    deduplicated: false,
    replaced: null,
    warnings: [...dedupeWarnings, ...conflictWarnings],
  };
}

export async function updateMemory(db, id, patch = {}, { supersedes = [], actor = 'agent', identity = null } = {}) {
  const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) throw new Error(`memory not found: ${id}`);
  const before = rowToMemory(row);
  if (identity && !canWrite(identity, before)) throw new Error(`permission denied: ${id}`);

  const next = {
    title: row.title,
    body: row.body,
    gist: row.gist ?? null,
    owner: row.owner ?? 'local',
    teamId: row.team_id ?? null,
    visibility: row.visibility ?? 'private',
    kind: row.kind,
    importance: row.importance,
    confidence: row.confidence,
    tags: row.tags,
    pinned: row.pinned,
    status: row.status,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    key: row.slot_key ?? row.key ?? null,
    expiresAt: row.expires_at,
    suspicious: row.suspicious,
    protected: row.protected,
  };

  if (patch.title !== undefined) next.title = normalizeTitle(patch.title);
  if (patch.body !== undefined || patch.content !== undefined) {
    next.body = redactSecrets(String(patch.body ?? patch.content).trim());
    next.gist = normalizeGist(patch.gist, next.body);
  } else if (patch.gist !== undefined) {
    next.gist = normalizeGist(patch.gist, next.body);
  }
  if (patch.kind !== undefined) {
    if (!MEMORY_KINDS.includes(patch.kind)) throw new Error(`unknown kind: ${patch.kind}`);
    next.kind = patch.kind;
  }
  if (patch.visibility !== undefined) {
    next.visibility = normalizeVisibility(patch.visibility);
    if (next.visibility === 'shared') {
      const team = teamFor(identity, next.teamId);
      if (!team) throw new Error('shared visibility requires a team workspace');
      next.teamId = team;
    }
  }
  if (patch.owner !== undefined && identity?.role === 'admin') {
    next.owner = ownerFor(identity, patch.owner);
  }
  if (patch.importance !== undefined) next.importance = clamp(Number(patch.importance), 0, 1);
  if (patch.confidence !== undefined) next.confidence = clamp(Number(patch.confidence), 0, 1);
  if (patch.tags !== undefined) {
    next.tags = JSON.stringify(Array.isArray(patch.tags) ? patch.tags.map(String) : []);
  }
  if (patch.pinned !== undefined) next.pinned = patch.pinned ? 1 : 0;
  if (patch.protected !== undefined) next.protected = patch.protected ? 1 : 0;
  else if (patch.kind === 'constraint') next.protected = 1;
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
    const holder = await db.prepare("SELECT id FROM memories WHERE scope = ? AND slot_key = ? AND status = 'active' AND id != ?")
      .get(row.scope, next.key, id);
    if (holder) throw new Error(`key ${next.key} is already used by ${holder.id}; supersede it explicitly`);
  }

  next.suspicious = detectSuspicious(`${next.title}\n${next.body}`) ? 1 : 0;
  const hash = contentHash(next.title, next.body);
  const now = nowIso();

  const superseded = [];
  for (const oldId of supersedes) {
    if (oldId === id) continue;
    const old = await db.prepare('SELECT * FROM memories WHERE id = ?').get(oldId);
    if (!old) continue;
    await db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
      .run(now, now, oldId);
    await db.prepare(insertIgnoreSql(db.dialect, 'links', ['src', 'dst', 'relation', 'created_at']))
      .run(id, oldId, 'supersedes', now);
    superseded.push(oldId);
    await logEvent(db, oldId, 'supersede', rowToMemory(old), { id: oldId, status: 'superseded', validTo: now }, actor);
  }

  await db.prepare(`UPDATE memories SET title = ?, body = ?, gist = ?, owner = ?, team_id = ?, visibility = ?,
      kind = ?, importance = ?, confidence = ?,
      tags = ?, pinned = ?, protected = ?, status = ?, content_hash = ?, valid_from = ?, valid_to = ?, updated_at = ?,
      slot_key = ?, suspicious = ?, expires_at = ?
    WHERE id = ?`)
    .run(
      next.title, next.body, next.gist, next.owner, next.teamId, next.visibility,
      next.kind, next.importance, next.confidence,
      next.tags, next.pinned, next.protected, next.status, hash, next.validFrom, next.validTo, now,
      next.key, next.suspicious, next.expiresAt, id,
    );

  const memory = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(id));
  await logEvent(db, id, 'update', before, memory, actor);
  await embedMemoryBestEffort(db, memory);

  const scopeInfo = resolveScope(row.scope, { projectId: row.project_id, sessionId: row.session_id });
  return {
    memory,
    superseded,
    warnings: await findConflicts(db, {
      title: memory.title,
      body: memory.body,
      projectId: scopeInfo.projectId,
      sessionId: scopeInfo.sessionId,
      excludeId: id,
    }),
  };
}

export async function deleteMemory(db, id, { hard = false, actor = 'agent', identity = null } = {}) {
  const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) throw new Error(`memory not found: ${id}`);
  const before = rowToMemory(row);
  if (identity && !canWrite(identity, before, { remove: true })) throw new Error(`permission denied: ${id}`);

  if (hard) {
    try {
      await db.prepare('DELETE FROM embeddings WHERE memory_id = ?').run(id);
    } catch {}
    await db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    await logEvent(db, id, 'delete_hard', before, null, actor);
    return { id, deleted: true, hard: true };
  }

  const now = nowIso();
  await db.prepare("UPDATE memories SET status = 'deleted', valid_to = ?, updated_at = ? WHERE id = ?")
    .run(now, now, id);
  await logEvent(db, id, 'delete', before, { id, status: 'deleted', validTo: now }, actor);
  return { id, deleted: true, hard: false };
}

export async function getMemories(db, ids = [], { identity = null } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const visible = visibilityWhere(identity);
  const byId = new Map();
  for (const batch of chunks(ids)) {
    const rows = await db.prepare(`SELECT * FROM memories
      WHERE id IN (${batch.map(() => '?').join(',')})${visible.sql ? ` AND ${visible.sql}` : ''}`)
      .all(...batch, ...visible.params);
    for (const row of rows) byId.set(row.id, rowToMemory(row));
  }
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

export async function listMemories(db, filter = {}) {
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
    where.push('slot_key = ?');
    params.push(filter.key);
  }

  if (filter.identity) {
    const visible = visibilityWhere(filter.identity);
    if (visible.sql) {
      where.push(visible.sql);
      params.push(...visible.params);
    }
  }

  const limit = clamp(Number(filter.limit ?? 50), 1, 10000);
  const offset = Math.max(0, Number(filter.offset ?? 0) || 0);
  const sql = `SELECT * FROM memories
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY pinned DESC, importance DESC, COALESCE(last_used_at, updated_at) DESC
    LIMIT ? OFFSET ?`;
  const rows = await db.prepare(sql).all(...params, limit, offset);
  return rows.map(rowToMemory);
}

export async function linkMemories(db, src, dst, relation = 'relates_to', { apply = false, actor = 'agent', why = '' } = {}) {
  if (!LINK_RELATIONS.includes(relation)) throw new Error(`unknown relation: ${relation}`);
  await db.prepare(insertIgnoreSql(db.dialect, 'links', ['src', 'dst', 'relation', 'created_at']))
    .run(src, dst, relation, nowIso());
  // Связь с обоснованием — утверждение участника, и граф её читает; связь без
  // обоснования уходит в предложения, потому что похожесть ещё не утверждение.
  const { curateEdge, proposeEdge, countProposed } = await import('./links.mjs');
  if (String(why || '').trim().length >= 8) {
    await assertLinkBudget(db, { src, dst, actor });
    await curateEdge(db, { src, dst, relation, note: why, by: actor });
  } else {
    await proposeEdge(db, { src, dst, relation, note: '', by: actor });
  }
  if (apply && relation === 'supersedes') {
    const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(dst);
    if (row && row.status === 'active') {
      const now = nowIso();
      await db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
        .run(now, now, dst);
      await logEvent(db, dst, 'supersede', rowToMemory(row), { id: dst, status: 'superseded', validTo: now, supersededBy: src }, actor);
    }
  }
  return { src, dst, relation };
}

export async function supersedeMemory(db, oldId, newId, { actor = 'agent' } = {}) {
  if (!oldId || !newId) throw new Error('supersede requires an old and a new memory id');
  if (oldId === newId) throw new Error('cannot supersede a memory with itself');
  const old = await db.prepare('SELECT * FROM memories WHERE id = ?').get(oldId);
  const fresh = await db.prepare('SELECT * FROM memories WHERE id = ?').get(newId);
  if (!old) throw new Error(`memory not found: ${oldId}`);
  if (!fresh) throw new Error(`memory not found: ${newId}`);
  if (fresh.status !== 'active') throw new Error(`cannot supersede into an inactive memory: ${newId}`);
  if (fresh.slot_key) {
    const holder = await db.prepare("SELECT id FROM memories WHERE scope = ? AND slot_key = ? AND status = 'active' AND id NOT IN (?, ?)")
      .get(fresh.scope, fresh.slot_key, oldId, newId);
    if (holder) throw new Error(`key ${fresh.slot_key} is already used by ${holder.id}; supersede it explicitly`);
  }
  const now = nowIso();
  await db.prepare(insertIgnoreSql(db.dialect, 'links', ['src', 'dst', 'relation', 'created_at']))
    .run(newId, oldId, 'supersedes', now);
  // Замена — это утверждение самого автора записи, а не догадка сбоку:
  // поэтому ребро курируемое, с причиной, названной в момент замены.
  const { curateEdge } = await import('./links.mjs');
  await curateEdge(db, {
    src: newId,
    dst: oldId,
    relation: 'supersedes',
    note: 'the newer memory states a different value for the same fact',
    by: actor,
  });
  if (old.status === 'active') {
    await db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
      .run(now, now, oldId);
    await logEvent(db, oldId, 'supersede', rowToMemory(old), { id: oldId, status: 'superseded', validTo: now, supersededBy: newId }, actor);
  }
  return { superseded: oldId, by: newId, validTo: now };
}

export async function memoryStats(db) {
  const count = async (sql, ...params) => Number((await db.prepare(sql).get(...params))?.n ?? 0);
  const byStatus = {};
  for (const status of MEMORY_STATUSES) {
    byStatus[status] = await count('SELECT COUNT(*) AS n FROM memories WHERE status = ?', status);
  }
  const byTrust = {};
  for (const trust of TRUST_LEVELS) {
    byTrust[trust] = await count('SELECT COUNT(*) AS n FROM memories WHERE trust = ?', trust);
  }
  const info = await db.info();
  return {
    total: await count('SELECT COUNT(*) AS n FROM memories'),
    byStatus,
    byTrust,
    pinned: await count("SELECT COUNT(*) AS n FROM memories WHERE pinned = 1 AND status = 'active'"),
    protected: await count("SELECT COUNT(*) AS n FROM memories WHERE protected = 1 AND status = 'active'"),
    projects: await count('SELECT COUNT(DISTINCT project_id) AS n FROM memories WHERE project_id IS NOT NULL'),
    keys: await count("SELECT COUNT(DISTINCT slot_key) AS n FROM memories WHERE slot_key IS NOT NULL AND status = 'active'"),
    lessons: await count("SELECT COUNT(*) AS n FROM memories WHERE kind = 'lesson' AND status = 'active'"),
    procedures: await count("SELECT COUNT(*) AS n FROM memories WHERE kind = 'procedure' AND status = 'active'"),
    failed: await count("SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND failure_count > 0"),
    suspicious: await count("SELECT COUNT(*) AS n FROM memories WHERE suspicious = 1 AND status = 'active'"),
    noisy: await count("SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND injected_count >= 3 AND expanded_count = 0"),
    shared: await count("SELECT COUNT(*) AS n FROM memories WHERE status = 'active' AND visibility = 'shared'"),
    owners: await count("SELECT COUNT(DISTINCT owner) AS n FROM memories WHERE status = 'active'"),
    injectedTotal: await count('SELECT COALESCE(SUM(injected_count), 0) AS n FROM memories'),
    expandedTotal: await count('SELECT COALESCE(SUM(expanded_count), 0) AS n FROM memories'),
    successTotal: await count('SELECT COALESCE(SUM(success_count), 0) AS n FROM memories'),
    failureTotal: await count('SELECT COALESCE(SUM(failure_count), 0) AS n FROM memories'),
    episodes: await count('SELECT COUNT(*) AS n FROM episodes'),
    rawEpisodes: await count("SELECT COUNT(*) AS n FROM episodes WHERE status = 'raw'"),
    injections: await count('SELECT COUNT(*) AS n FROM injections'),
    dbBytes: info.bytes,
    driver: info.driver,
    target: info.target,
  };
}

export async function recordInjection(db, { sessionId = null, reason, ids = [], bytes = 0, promptHash = null } = {}) {
  await db.prepare('INSERT INTO injections(session_id, reason, memory_ids, bytes, prompt_hash, ts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sessionId, reason, JSON.stringify(ids), bytes, promptHash, nowIso());
  for (const batch of chunks(ids)) {
    await db.prepare(`UPDATE memories SET injected_count = injected_count + 1
      WHERE id IN (${batch.map(() => '?').join(',')})`).run(...batch);
  }
}

export async function markUsed(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  let changed = 0;
  const now = nowIso();
  for (const batch of chunks(ids)) {
    const result = await db.prepare(`UPDATE memories SET last_used_at = ?, use_count = use_count + 1
      WHERE id IN (${batch.map(() => '?').join(',')})`).run(now, ...batch);
    changed += Number(result.changes || 0);
  }
  return changed;
}

export async function markExpanded(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  let changed = 0;
  const now = nowIso();
  for (const batch of chunks(ids)) {
    const result = await db.prepare(`UPDATE memories
      SET expanded_count = expanded_count + 1, last_used_at = ?, use_count = use_count + 1
      WHERE id IN (${batch.map(() => '?').join(',')})`).run(now, ...batch);
    changed += Number(result.changes || 0);
  }
  return changed;
}

export async function recordOutcome(db, id, { outcome, note = null, actor = 'agent', identity = null } = {}) {
  if (!['success', 'failure'].includes(outcome)) throw new Error(`unknown outcome: ${outcome}`);
  const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!row) throw new Error(`memory not found: ${id}`);
  const before = rowToMemory(row);
  if (identity && !canWrite(identity, before)) throw new Error(`permission denied: ${id}`);
  const success = outcome === 'success';
  const confidence = clamp(success
    ? row.confidence + (1 - row.confidence) * 0.15
    : row.confidence * 0.85, 0, 1);
  const importance = row.pinned || row.protected
    ? row.importance
    : clamp(success
      ? row.importance + (1 - row.importance) * 0.1
      : Math.max(0.05, row.importance * 0.9), 0, 1);
  const now = nowIso();
  const successCount = Number(row.success_count || 0) + (success ? 1 : 0);
  const failureCount = Number(row.failure_count || 0) + (success ? 0 : 1);
  await db.prepare(`UPDATE memories SET confidence = ?, importance = ?, success_count = ?, failure_count = ?,
      last_outcome_at = ?, updated_at = ? WHERE id = ?`)
    .run(confidence, importance, successCount, failureCount, now, now, id);
  const memory = rowToMemory(await db.prepare('SELECT * FROM memories WHERE id = ?').get(id));
  await logEvent(db, id, `outcome_${outcome}`, before, { ...memory, outcome, note: note || null }, actor);
  return { memory, outcome, note: note || null };
}

export async function importMemory(db, record = {}) {
  const raw = redactSecrets(String(record.body ?? record.content ?? '').trim());
  const limit = bodyLimit();
  const body = record.allowLong || raw.length <= limit
    ? raw
    : `${raw.slice(0, limit)}\n… [truncated ${raw.length - limit} chars]`;
  if (!body) throw new Error('memory body is required');
  const scopeInput = record.scope || 'project';
  const { scope, projectId, sessionId } = resolveScope(scopeInput, record);
  const title = normalizeTitle(record.title || body);
  const hash = contentHash(title, body);
  const name = normalizeKey(record.key);
  const gist = normalizeGist(record.gist, body);
  const trust = normalizeTrust(record.trust || 'import');
  const suspicious = detectSuspicious(`${title}\n${body}`) ? 1 : 0;
  const expiresAt = record.expiresAt || record.expires_at || expiresAtFrom(record);
  const now = nowIso();

  if (record.id) {
    const existingId = await db.prepare('SELECT id FROM memories WHERE id = ?').get(record.id);
    if (existingId) return { id: existingId.id, imported: false };
  }
  const existing = await db.prepare(
    "SELECT * FROM memories WHERE content_hash = ? AND scope = ? AND status = 'active' LIMIT 1",
  ).get(hash, scope);
  if (existing && !name) return { id: existing.id, imported: false };

  let replacedSlot = null;
  if (name) {
    const slot = await db.prepare("SELECT id FROM memories WHERE scope = ? AND slot_key = ? AND status = 'active'")
      .get(scope, name);
    if (slot) {
      await db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
        .run(now, now, slot.id);
      replacedSlot = slot.id;
    }
  }

  const id = record.id || newMemoryId();
  const kind = record.kind || 'fact';
  const protectedValue = record.protected !== undefined
    ? (record.protected ? 1 : 0)
    : (kind === 'constraint' ? 1 : 0);
  const createdAt = record.createdAt || record.created_at || now;
  const updatedAt = record.updatedAt || record.updated_at || createdAt;
  await db.prepare(`INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body, gist,
      owner, team_id, visibility,
      importance, confidence, status, pinned, tags, meta, content_hash,
      valid_from, valid_to, created_at, updated_at, last_used_at, use_count,
      source_session, source_turn, source_path, slot_key, trust, suspicious, expires_at,
      injected_count, expanded_count, source_agent, protected, success_count, failure_count, last_outcome_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id, scope, projectId, sessionId,
      kind, title, body, gist,
      record.owner || 'local', record.teamId || record.team_id || null, normalizeVisibility(record.visibility),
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
      protectedValue,
      Number(record.successCount ?? record.success_count ?? 0),
      Number(record.failureCount ?? record.failure_count ?? 0),
      record.lastOutcomeAt ?? record.last_outcome_at ?? null,
    );
  const created = await db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (replacedSlot) {
    await db.prepare(insertIgnoreSql(db.dialect, 'links', ['src', 'dst', 'relation', 'created_at']))
      .run(id, replacedSlot, 'supersedes', now);
  }
  await logEvent(db, id, 'import', null, rowToMemory(created), 'import');
  return { id, imported: true };
}
