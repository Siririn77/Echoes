import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from './db.mjs';
import { pruneEpisodes } from './episodes.mjs';
import { backupsDir } from './paths.mjs';

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

export function expireMemories(db, { now = Date.now() } = {}) {
  const iso = new Date(now).toISOString();
  const result = db.prepare(`UPDATE memories SET status = 'expired', updated_at = ?
    WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`)
    .run(iso, iso);
  return Number(result.changes);
}

export function decayImportance(db, {
  halfLifeDays = 90,
  now = Date.now(),
  minImportance = 0.05,
  maxPerRunDays = 90,
} = {}) {
  const last = Date.parse(getMeta(db, 'last_decay_at') || '');
  if (Number.isFinite(last) && now - last < 86400000) return 0;
  const elapsedDays = Number.isFinite(last) ? Math.min((now - last) / 86400000, maxPerRunDays) : 1;
  const factor = Math.pow(0.5, elapsedDays / Math.max(1, halfLifeDays));
  if (factor >= 0.999) return 0;
  const result = db.prepare("UPDATE memories SET importance = MAX(?, importance * ?) WHERE status = 'active' AND pinned = 0")
    .run(minImportance, factor);
  setMeta(db, 'last_decay_at', new Date(now).toISOString());
  return Number(result.changes);
}

export function archiveStale(db, {
  archiveAfterDays = 180,
  now = Date.now(),
  importanceBelow = 0.2,
} = {}) {
  const cutoff = new Date(now - archiveAfterDays * 86400000).toISOString();
  const result = db.prepare(`UPDATE memories SET status = 'archived', updated_at = ?
    WHERE status = 'active' AND pinned = 0 AND importance < ?
      AND COALESCE(last_used_at, updated_at, created_at) < ?`)
    .run(new Date(now).toISOString(), importanceBelow, cutoff);
  return Number(result.changes);
}

export function promoteHot(db, { threshold = 5, target = 0.8, now = Date.now() } = {}) {
  const iso = new Date(now).toISOString();
  const result = db.prepare(`UPDATE memories SET importance = MAX(importance, ?), updated_at = ?
    WHERE status = 'active' AND pinned = 0 AND use_count >= ? AND importance < ?`)
    .run(target, iso, threshold, target);
  return Number(result.changes);
}

export function dedupeByContentHash(db, { now = nowIso() } = {}) {
  const groups = db.prepare(`SELECT content_hash, scope, COUNT(*) AS n FROM memories
    WHERE status = 'active' GROUP BY content_hash, scope HAVING n > 1`).all();
  let changed = 0;
  for (const group of groups) {
    const rows = db.prepare(`SELECT * FROM memories
      WHERE content_hash = ? AND scope = ? AND status = 'active'
      ORDER BY pinned DESC, importance DESC, updated_at DESC`).all(group.content_hash, group.scope);
    const [keep, ...rest] = rows;
    if (!keep) continue;
    for (const row of rest) {
      db.prepare("UPDATE memories SET status = 'superseded', valid_to = ?, updated_at = ? WHERE id = ?")
        .run(now, now, row.id);
      changed += 1;
    }
  }
  return changed;
}

export function vacuumIfNeeded(db, { minFreePages = 500 } = {}) {
  db.exec('PRAGMA optimize;');
  const freePages = Number(db.prepare('PRAGMA freelist_count').get().freelist_count || 0);
  if (freePages >= minFreePages) {
    db.exec('VACUUM;');
    return true;
  }
  return false;
}

export function quickCheck(db) {
  const row = db.prepare('PRAGMA quick_check').get();
  return row ? String(Object.values(row)[0]) : 'unknown';
}

export function backupDatabase(db, { dir = backupsDir(), keep = 7, now = new Date() } = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const day = now.toISOString().slice(0, 10);
    const file = path.join(dir, `memory-${day}.db`);
    if (fs.existsSync(file)) return { created: false, file, removed: 0 };
    db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
    const entries = fs.readdirSync(dir)
      .filter((name) => /^memory-\d{4}-\d{2}-\d{2}\.db$/.test(name))
      .sort()
      .reverse();
    let removed = 0;
    for (const name of entries.slice(Math.max(1, keep))) {
      try {
        fs.unlinkSync(path.join(dir, name));
        removed += 1;
      } catch {}
    }
    return { created: true, file, removed };
  } catch (error) {
    return { created: false, file: null, removed: 0, error: error.message };
  }
}

export function runMaintenance(db, { config, now = Date.now(), full = false } = {}) {
  const expired = expireMemories(db, { now });
  const decayed = decayImportance(db, { halfLifeDays: config.importanceHalfLifeDays, now });
  const archived = archiveStale(db, { archiveAfterDays: config.archiveAfterDays, now });
  const promoted = promoteHot(db, { threshold: config.hotUseThreshold, now });
  const deduped = full ? dedupeByContentHash(db) : 0;
  const pruned = full ? pruneEpisodes(db, { retentionDays: config.episodeRetentionDays, now }) : 0;
  const backup = full
    ? backupDatabase(db, { keep: config.backupKeep, now: new Date(now) })
    : { created: false, file: null, removed: 0 };
  const integrity = full ? quickCheck(db) : 'skipped';
  const vacuumed = full ? vacuumIfNeeded(db) : false;
  return { expired, decayed, archived, promoted, deduped, pruned, backup, integrity, vacuumed };
}
