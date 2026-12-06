import crypto from 'node:crypto';
import { nowIso, newEpisodeId } from './db.mjs';

function rowToEpisode(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    projectId: row.project_id,
    cwd: row.cwd,
    userPrompt: row.user_prompt,
    responseText: row.response_text,
    transcriptPath: row.transcript_path,
    stopHookActive: Boolean(row.stop_hook_active),
    status: row.status,
    createdAt: row.created_at,
  };
}

export function recordEpisode(db, data = {}) {
  const prompt = data.userPrompt ? String(data.userPrompt).slice(0, 4000) : null;
  const response = data.responseText ? String(data.responseText).slice(0, 4000) : null;
  const transcript = data.transcriptPath || null;
  if (!prompt && !response && !transcript) return { episode: null, deduplicated: true };

  const hash = crypto.createHash('sha256')
    .update(`${data.sessionId ?? ''}|${data.turnId ?? ''}|${prompt ?? ''}|${response ?? ''}|${transcript ?? ''}`)
    .digest('hex');
  const existing = db.prepare('SELECT * FROM episodes WHERE content_hash = ? LIMIT 1').get(hash);
  if (existing) return { episode: rowToEpisode(existing), deduplicated: true };

  const id = newEpisodeId();
  db.prepare(`INSERT INTO episodes(
      id, session_id, turn_id, project_id, cwd, user_prompt, response_text,
      transcript_path, stop_hook_active, status, content_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id,
      data.sessionId ?? null,
      data.turnId ?? null,
      data.projectId ?? null,
      data.cwd ?? null,
      prompt,
      response,
      transcript,
      data.stopHookActive ? 1 : 0,
      data.status || 'raw',
      hash,
      nowIso(),
    );
  return {
    episode: rowToEpisode(db.prepare('SELECT * FROM episodes WHERE id = ?').get(id)),
    deduplicated: false,
  };
}

export function listEpisodes(db, { status = 'raw', limit = 10, sessionId = null } = {}) {
  const where = [];
  const params = [];
  if (status && status !== 'all') {
    where.push('status = ?');
    params.push(status);
  }
  if (sessionId) {
    where.push('session_id = ?');
    params.push(sessionId);
  }
  const sql = `SELECT * FROM episodes ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC LIMIT ?`;
  return db.prepare(sql).all(...params, Math.min(100, Math.max(1, Number(limit) || 10))).map(rowToEpisode);
}

export function markEpisodesDistilled(db, ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const stmt = db.prepare("UPDATE episodes SET status = 'distilled' WHERE id = ? AND status = 'raw'");
  let changed = 0;
  for (const id of ids) changed += Number(stmt.run(id).changes || 0);
  return changed;
}

export function pruneEpisodes(db, { retentionDays = 30, now = Date.now() } = {}) {
  const distilledCutoff = new Date(now - retentionDays * 86400000).toISOString();
  const rawCutoff = new Date(now - retentionDays * 3 * 86400000).toISOString();
  const distilled = db.prepare("DELETE FROM episodes WHERE status != 'raw' AND created_at < ?").run(distilledCutoff);
  const raw = db.prepare("DELETE FROM episodes WHERE status = 'raw' AND created_at < ?").run(rawCutoff);
  return Number(distilled.changes) + Number(raw.changes);
}
