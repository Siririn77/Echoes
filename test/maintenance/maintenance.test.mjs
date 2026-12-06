import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { recordEpisode, pruneEpisodes } = await import('../../lib/episodes.mjs');
const {
  expireMemories,
  decayImportance,
  archiveStale,
  promoteHot,
  dedupeByContentHash,
  vacuumIfNeeded,
  quickCheck,
  backupDatabase,
  runMaintenance,
} = await import('../../lib/maintenance.mjs');

const db = openDatabase();
const projectId = 'aaaabbbbcccc';

function daysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

test('decay lowers importance slowly and at most once per day', () => {
  const { memory } = addMemory(db, {
    body: 'Decay target.',
    scope: 'global',
    importance: 0.8,
  });
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('last_decay_at', daysAgo(180));
  const changed = decayImportance(db, { halfLifeDays: 90, minImportance: 0.05 });
  assert.ok(changed >= 1);
  const after = db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id).importance;
  assert.ok(after < 0.8);
  assert.ok(after >= 0.05);
  assert.equal(decayImportance(db, { halfLifeDays: 90 }), 0);
});

test('stale low-importance memories are archived', () => {
  const { memory } = addMemory(db, {
    body: 'Old unimportant fact.',
    scope: 'project',
    projectId,
    importance: 0.1,
  });
  db.prepare('UPDATE memories SET created_at = ?, updated_at = ?, last_used_at = NULL WHERE id = ?')
    .run(daysAgo(400), daysAgo(400), memory.id);
  const archived = archiveStale(db, { archiveAfterDays: 180 });
  assert.ok(archived >= 1);
  const status = db.prepare('SELECT status FROM memories WHERE id = ?').get(memory.id).status;
  assert.equal(status, 'archived');
});

test('dedupe keeps one active row per hash and scope', () => {
  const { memory } = addMemory(db, {
    body: 'Duplicate candidate.',
    title: 'Duplicate candidate',
    scope: 'project',
    projectId,
  });
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(memory.id);
  db.prepare(`INSERT INTO memories(
      id, scope, project_id, session_id, kind, title, body, importance, confidence, status, pinned,
      tags, meta, content_hash, valid_from, valid_to, created_at, updated_at, last_used_at, use_count,
      source_session, source_turn, source_path
    ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'active', 0, ?, '{}', ?, NULL, NULL, ?, ?, NULL, 0, NULL, NULL, NULL)`)
    .run(
      'M:dupdupdupdup',
      row.scope,
      row.project_id,
      row.kind,
      row.title,
      row.body,
      row.importance,
      row.confidence,
      row.tags,
      row.content_hash,
      row.created_at,
      row.updated_at,
    );

  const changed = dedupeByContentHash(db);
  assert.ok(changed >= 1);
  const active = db.prepare("SELECT COUNT(*) AS n FROM memories WHERE content_hash = ? AND scope = ? AND status = 'active'")
    .get(row.content_hash, row.scope).n;
  assert.equal(active, 1);
});

test('prunes old distilled and very old raw episodes', () => {
  const first = recordEpisode(db, { sessionId: 's', userPrompt: 'old distilled', transcriptPath: '/tmp/t1' }).episode;
  const second = recordEpisode(db, { sessionId: 's', userPrompt: 'old raw', transcriptPath: '/tmp/t2' }).episode;
  db.prepare("UPDATE episodes SET status = 'distilled', created_at = ? WHERE id = ?").run(daysAgo(40), first.id);
  db.prepare('UPDATE episodes SET created_at = ? WHERE id = ?').run(daysAgo(100), second.id);

  const pruned = pruneEpisodes(db, { retentionDays: 30 });
  assert.ok(pruned >= 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE id IN (?, ?)').get(first.id, second.id).n, 0);
});

test('vacuum is safe and reports a boolean', () => {
  assert.equal(typeof vacuumIfNeeded(db), 'boolean');
});

test('runMaintenance returns a summary', () => {
  const result = runMaintenance(db, { config: DEFAULT_CONFIG, full: true });
  for (const key of ['decayed', 'archived', 'deduped', 'pruned', 'vacuumed']) {
    assert.ok(key in result);
  }
});

test('expires memories whose ttl has passed', () => {
  const { memory } = addMemory(db, {
    body: 'Short-lived note.',
    scope: 'project',
    projectId,
    expiresAt: daysAgo(1),
  });
  assert.ok(expireMemories(db) >= 1);
  assert.equal(db.prepare('SELECT status FROM memories WHERE id = ?').get(memory.id).status, 'expired');
});

test('promotes frequently expanded memories toward main', () => {
  const { memory } = addMemory(db, {
    body: 'Frequently expanded fact.',
    scope: 'project',
    projectId,
    importance: 0.4,
  });
  db.prepare('UPDATE memories SET use_count = 10 WHERE id = ?').run(memory.id);
  assert.ok(promoteHot(db, { threshold: 5 }) >= 1);
  assert.equal(db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id).importance, 0.8);
});

test('quick check reports ok', () => {
  assert.equal(quickCheck(db), 'ok');
});

test('daily backups rotate and stay inside the keep limit', () => {
  const dir = tempDir('kimi-memory-backups-');
  const first = backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-01T00:00:00Z') });
  const second = backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-02T00:00:00Z') });
  const third = backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-03T00:00:00Z') });
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.equal(third.created, true);
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.db'));
  assert.equal(files.length, 2);
  assert.ok(files.includes('memory-2026-01-03.db'));
  assert.ok(files.includes('memory-2026-01-02.db'));
  assert.ok(!files.includes('memory-2026-01-01.db'));
});

test('same-day backup is not duplicated', () => {
  const dir = tempDir('kimi-memory-backups-');
  const now = new Date('2026-02-01T00:00:00Z');
  assert.equal(backupDatabase(db, { dir, keep: 7, now }).created, true);
  assert.equal(backupDatabase(db, { dir, keep: 7, now }).created, false);
  assert.equal(fs.readdirSync(dir).length, 1);
});

test.after(() => db.close());
