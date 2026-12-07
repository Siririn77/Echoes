import { createHash } from 'node:crypto';
import { nowIso } from './db.mjs';
import { deriveGist } from './text.mjs';
import { pruneEpisodes } from './episodes.mjs';
import { backupsDir } from './paths.mjs';
import { scalarMax, metaUpsertSql } from './db/sql.mjs';

async function getMeta(db, key) {
  const row = await db.prepare('SELECT meta_value FROM meta WHERE meta_key = ?').get(key);
  return row ? row.meta_value : null;
}

async function setMeta(db, key, value) {
  await db.prepare(metaUpsertSql(db.dialect)).run(key, value);
}

export async function expireMemories(db, { now = Date.now() } = {}) {
  const iso = new Date(now).toISOString();
  const result = await db.prepare(`UPDATE memories SET status = 'expired', updated_at = ?
    WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`)
    .run(iso, iso);
  return Number(result.changes);
}

export async function decayImportance(db, {
  halfLifeDays = 90,
  now = Date.now(),
  minImportance = 0.05,
  maxPerRunDays = 90,
} = {}) {
  const last = Date.parse((await getMeta(db, 'last_decay_at')) || '');
  if (Number.isFinite(last) && now - last < 86400000) return 0;
  const elapsedDays = Number.isFinite(last) ? Math.min((now - last) / 86400000, maxPerRunDays) : 1;
  const factor = Math.pow(0.5, elapsedDays / Math.max(1, halfLifeDays));
  if (factor >= 0.999) return 0;
  const result = await db.prepare(`UPDATE memories SET importance = ${scalarMax(db.dialect)}(?, importance * ?)
    WHERE status = 'active' AND pinned = 0 AND protected = 0`)
    .run(minImportance, factor);
  await setMeta(db, 'last_decay_at', new Date(now).toISOString());
  return Number(result.changes);
}

export async function archiveStale(db, {
  archiveAfterDays = 180,
  now = Date.now(),
  importanceBelow = 0.2,
} = {}) {
  const cutoff = new Date(now - archiveAfterDays * 86400000).toISOString();
  const result = await db.prepare(`UPDATE memories SET status = 'archived', updated_at = ?
    WHERE status = 'active' AND pinned = 0 AND protected = 0 AND importance < ?
      AND COALESCE(last_used_at, updated_at, created_at) < ?`)
    .run(new Date(now).toISOString(), importanceBelow, cutoff);
  return Number(result.changes);
}

export async function promoteHot(db, { threshold = 5, target = 0.8, now = Date.now() } = {}) {
  const iso = new Date(now).toISOString();
  const result = await db.prepare(`UPDATE memories SET importance = ${scalarMax(db.dialect)}(importance, ?), updated_at = ?
    WHERE status = 'active' AND pinned = 0 AND use_count >= ? AND importance < ?`)
    .run(target, iso, threshold, target);
  return Number(result.changes);
}

export async function protectRules(db) {
  const result = await db.prepare(`UPDATE memories SET protected = 1
    WHERE protected = 0 AND status = 'active'
      AND (kind = 'constraint' OR (kind = 'preference' AND importance >= 0.8))`)
    .run();
  return Number(result.changes);
}

export async function promoteProven(db, { threshold = 2, target = 0.8, now = Date.now() } = {}) {
  const iso = new Date(now).toISOString();
  const result = await db.prepare(`UPDATE memories SET importance = ${scalarMax(db.dialect)}(importance, ?), updated_at = ?
    WHERE status = 'active' AND pinned = 0 AND kind IN ('lesson', 'procedure')
      AND success_count >= ? AND success_count > failure_count AND importance < ?`)
    .run(target, iso, threshold, target);
  return Number(result.changes);
}

export async function dedupeByContentHash(db, { now = nowIso() } = {}) {
  const groups = await db.prepare(`SELECT content_hash, scope, COUNT(*) AS n FROM memories
    WHERE status = 'active' GROUP BY content_hash, scope HAVING COUNT(*) > 1`).all();
  let changed = 0;
  for (const group of groups) {
    const rows = await db.prepare(`SELECT * FROM memories
      WHERE content_hash = ? AND scope = ? AND status = 'active'
      ORDER BY protected DESC, pinned DESC, importance DESC, updated_at DESC`).all(group.content_hash, group.scope);
    const [keep, ...rest] = rows;
    if (!keep) continue;
    for (const row of rest) {
      await db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
        .run(now, now, row.id);
      changed += 1;
    }
  }
  return changed;
}

export async function vacuumIfNeeded(db) {
  if (!db.capabilities.fts) {
    const result = await db.maintain();
    return Boolean(result?.vacuumed);
  }
  const result = await db.maintain();
  return Boolean(result?.vacuumed);
}

export async function quickCheck(db) {
  try {
    return await db.quickCheck();
  } catch (error) {
    return `error: ${error.message}`;
  }
}

export async function backupDatabase(db, { dir = backupsDir(), keep = 7, now = new Date() } = {}) {
  try {
    return await db.backup({ dir, keep, now });
  } catch (error) {
    return { created: false, file: null, removed: 0, error: error.message };
  }
}

export async function pruneEvents(db, { retentionDays = 90, now = Date.now() } = {}) {
  const cutoff = new Date(now - retentionDays * 86400000).toISOString();
  const result = await db.prepare('DELETE FROM events WHERE ts < ?').run(cutoff);
  return Number(result.changes);
}

export async function pruneInjections(db, { retentionDays = 30, now = Date.now() } = {}) {
  const cutoff = new Date(now - retentionDays * 86400000).toISOString();
  const result = await db.prepare('DELETE FROM injections WHERE ts < ?').run(cutoff);
  return Number(result.changes);
}

export async function backfillGists(db, { limit = 500, dryRun = false } = {}) {
  const cap = Math.min(5000, Math.max(1, Number(limit) || 500));
  const rows = await db.prepare(`SELECT id, body FROM memories
    WHERE status != 'deleted' AND (gist IS NULL OR gist = '')
    ORDER BY updated_at DESC LIMIT ?`).all(cap);

  let eligible = 0;
  let updated = 0;
  const samples = [];
  for (const row of rows) {
    const gist = deriveGist(row.body);
    if (!gist) continue;
    eligible += 1;
    if (!dryRun) {
      await db.prepare('UPDATE memories SET gist = ? WHERE id = ?').run(gist, row.id);
      updated += 1;
    }
    if (samples.length < 3) samples.push({ id: row.id, gist });
  }

  return { scanned: rows.length, eligible, updated, dryRun: Boolean(dryRun), samples };
}

// Старые события хранили полную копию тела. Переписываем их в компактный вид:
// тело ищется в memories, а в журнале остаются длина и хеш.
function compactEventRow(json) {
  if (!json) return json;
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }
  if (!parsed || typeof parsed !== 'object' || !('body' in parsed)) return json;
  const body = String(parsed.body ?? '');
  const { body: _drop, ...rest } = parsed;
  rest.bodyLen = body.length;
  rest.bodySha = body ? createHash('sha256').update(body).digest('hex').slice(0, 16) : null;
  return JSON.stringify(rest);
}

export async function compactEventHistory(db, { limit = 5000 } = {}) {
  const rows = await db.prepare(`SELECT seq, before_json, after_json FROM events
    WHERE after_json LIKE '%"body":%' OR before_json LIKE '%"body":%'
    LIMIT ?`).all(limit);
  for (const row of rows) {
    await db.prepare('UPDATE events SET before_json = ?, after_json = ? WHERE seq = ?')
      .run(compactEventRow(row.before_json), compactEventRow(row.after_json), row.seq);
  }
  return rows.length;
}

// Раз в сутки собирает предложения связей из общих сущностей. Пишутся только
// предложения: граф от этого не меняется, подпись остаётся за человеком.
async function suggestionPass(db, { config, now, full }) {
  if (!full || config.linksSuggest === false) return null;
  const last = await getMeta(db, 'links_suggest_at');
  if (last && now - Date.parse(last) < 24 * 3600 * 1000) return null;
  const { suggestLinksFromEntities, writeSuggestions } = await import('./link-suggest.mjs');
  const suggestions = await suggestLinksFromEntities(db, { limit: 200 });
  const written = await writeSuggestions(db, suggestions);
  await setMeta(db, 'links_suggest_at', new Date(now).toISOString());
  return { proposed: written, skippedGroups: suggestions.skipped };
}

export async function runMaintenance(db, { config, now = Date.now(), full = false } = {}) {
  const protectedRules = await protectRules(db);
  const expired = await expireMemories(db, { now });
  const decayed = await decayImportance(db, { halfLifeDays: config.importanceHalfLifeDays, now });
  const promotedProven = await promoteProven(db, { now });
  const archived = await archiveStale(db, { archiveAfterDays: config.archiveAfterDays, now });
  const promoted = await promoteHot(db, { threshold: config.hotUseThreshold, now });
  const deduped = full ? await dedupeByContentHash(db) : 0;
  const pruned = full ? await pruneEpisodes(db, { retentionDays: config.episodeRetentionDays, now }) : 0;
  const prunedEvents = full ? await pruneEvents(db, { retentionDays: config.eventRetentionDays, now }) : 0;
  const prunedInjections = full ? await pruneInjections(db, { retentionDays: config.injectionRetentionDays, now }) : 0;
  const backup = full
    ? await backupDatabase(db, { keep: config.backupKeep, now: new Date(now) })
    : { created: false, file: null, removed: 0 };
  const integrity = full ? await quickCheck(db) : 'skipped';
  const vacuumed = full ? await vacuumIfNeeded(db) : false;
  const compactedEvents = full ? await compactEventHistory(db) : 0;
  let update = null;
  if (full) {
    try {
      const { updateStatus } = await import('./update.mjs');
      update = await updateStatus(db, { config, now });
    } catch (error) {
      update = { error: String(error.message || error) };
    }
  }
  const suggestions = await suggestionPass(db, { config, now, full });
  return {
    protectedRules,
    expired,
    decayed,
    archived,
    promoted,
    promotedProven,
    deduped,
    pruned,
    prunedEvents,
    prunedInjections,
    backup,
    integrity,
    vacuumed,
    suggestions,
    compactedEvents,
    update,
  };
}
