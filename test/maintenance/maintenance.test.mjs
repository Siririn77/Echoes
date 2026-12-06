import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  protectRules,
  promoteProven,
  dedupeByContentHash,
  vacuumIfNeeded,
  quickCheck,
  backupDatabase,
  backfillGists,
  runMaintenance,
} = await import('../../lib/maintenance.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

function daysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

test('decay lowers importance slowly and at most once per day', async () => {
  const { memory } = await addMemory(db, {
    body: 'Decay target.',
    scope: 'global',
    importance: 0.8,
  });
  await db.prepare('INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value')
    .run('last_decay_at', daysAgo(180));
  const changed = await decayImportance(db, { halfLifeDays: 90, minImportance: 0.05 });
  assert.ok(changed >= 1);
  const after = (await db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id)).importance;
  assert.ok(after < 0.8);
  assert.ok(after >= 0.05);
  assert.equal(await decayImportance(db, { halfLifeDays: 90 }), 0);
});

test('stale low-importance memories are archived', async () => {
  const { memory } = await addMemory(db, {
    body: 'Old unimportant fact.',
    scope: 'project',
    projectId,
    importance: 0.1,
  });
  await db.prepare('UPDATE memories SET created_at = ?, updated_at = ?, last_used_at = NULL WHERE id = ?')
    .run(daysAgo(400), daysAgo(400), memory.id);
  const archived = await archiveStale(db, { archiveAfterDays: 180 });
  assert.ok(archived >= 1);
  const status = (await db.prepare('SELECT status FROM memories WHERE id = ?').get(memory.id)).status;
  assert.equal(status, 'archived');
});

test('dedupe keeps one active row per hash and scope', async () => {
  const { memory } = await addMemory(db, {
    body: 'Duplicate candidate.',
    title: 'Duplicate candidate',
    scope: 'project',
    projectId,
  });
  const row = await db.prepare('SELECT * FROM memories WHERE id = ?').get(memory.id);
  await db.prepare(`INSERT INTO memories(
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

  const changed = await dedupeByContentHash(db);
  assert.ok(changed >= 1);
  const active = (await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE content_hash = ? AND scope = ? AND status = 'active'")
    .get(row.content_hash, row.scope)).n;
  assert.equal(Number(active), 1);
});

test('prunes old distilled and very old raw episodes', async () => {
  const first = (await recordEpisode(db, { sessionId: 's', userPrompt: 'old distilled', transcriptPath: '/tmp/t1' })).episode;
  const second = (await recordEpisode(db, { sessionId: 's', userPrompt: 'old raw', transcriptPath: '/tmp/t2' })).episode;
  await db.prepare("UPDATE episodes SET status = 'distilled', created_at = ? WHERE id = ?").run(daysAgo(40), first.id);
  await db.prepare('UPDATE episodes SET created_at = ? WHERE id = ?').run(daysAgo(100), second.id);

  const pruned = await pruneEpisodes(db, { retentionDays: 30 });
  assert.ok(pruned >= 2);
  assert.equal(Number((await db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE id IN (?, ?)').get(first.id, second.id)).n), 0);
});

test('vacuum is safe and reports a boolean', async () => {
  assert.equal(typeof await vacuumIfNeeded(db), 'boolean');
});

test('runMaintenance returns a summary', async () => {
  const result = await runMaintenance(db, { config: DEFAULT_CONFIG, full: true });
  for (const key of ['protectedRules', 'decayed', 'archived', 'promotedProven', 'deduped', 'pruned', 'vacuumed']) {
    assert.ok(key in result);
  }
});

test('protected rules are not decayed or archived', async () => {
  const { memory } = await addMemory(db, {
    body: 'Never use npm in this repository.',
    kind: 'constraint',
    scope: 'global',
    importance: 0.8,
  });
  assert.equal(memory.protected, true);
  await db.prepare('UPDATE memories SET created_at = ?, updated_at = ?, last_used_at = NULL WHERE id = ?')
    .run(daysAgo(400), daysAgo(400), memory.id);
  await db.prepare('INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value')
    .run('last_decay_at', daysAgo(180));

  await decayImportance(db, { halfLifeDays: 90 });
  const afterDecay = await db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id);
  assert.equal(afterDecay.importance, 0.8);

  await archiveStale(db, { archiveAfterDays: 180 });
  const afterArchive = await db.prepare('SELECT status FROM memories WHERE id = ?').get(memory.id);
  assert.equal(afterArchive.status, 'active');
});

test('protectRules protects high-importance preferences', async () => {
  const { memory } = await addMemory(db, {
    body: 'Prefer dark mode in terminals.',
    kind: 'preference',
    scope: 'global',
    importance: 0.9,
  });
  await db.prepare('UPDATE memories SET protected = 0 WHERE id = ?').run(memory.id);
  assert.ok((await protectRules(db)) >= 1);
  const row = await db.prepare('SELECT protected FROM memories WHERE id = ?').get(memory.id);
  assert.equal(row.protected, 1);
});

test('proven lessons and procedures are promoted', async () => {
  const { memory } = await addMemory(db, {
    body: 'Clear the cache before retrying the build.',
    kind: 'lesson',
    scope: 'global',
    importance: 0.3,
  });
  await db.prepare('UPDATE memories SET success_count = 3, failure_count = 1 WHERE id = ?').run(memory.id);
  assert.ok((await promoteProven(db)) >= 1);
  const row = await db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id);
  assert.equal(row.importance, 0.8);
});

test('expires memories whose ttl has passed', async () => {
  const { memory } = await addMemory(db, {
    body: 'Short-lived note.',
    scope: 'project',
    projectId,
    expiresAt: daysAgo(1),
  });
  assert.ok((await expireMemories(db)) >= 1);
  assert.equal((await db.prepare('SELECT status FROM memories WHERE id = ?').get(memory.id)).status, 'expired');
});

test('promotes frequently expanded memories toward main', async () => {
  const { memory } = await addMemory(db, {
    body: 'Frequently expanded fact.',
    scope: 'project',
    projectId,
    importance: 0.4,
  });
  await db.prepare('UPDATE memories SET use_count = 10 WHERE id = ?').run(memory.id);
  assert.ok((await promoteHot(db, { threshold: 5 })) >= 1);
  assert.equal((await db.prepare('SELECT importance FROM memories WHERE id = ?').get(memory.id)).importance, 0.8);
});

test('quick check reports ok', async () => {
  assert.equal(await quickCheck(db), 'ok');
});

test('daily backups rotate and stay inside the keep limit', async () => {
  const dir = tempDir('echoes-backups-');
  const first = await backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-01T00:00:00Z') });
  const second = await backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-02T00:00:00Z') });
  const third = await backupDatabase(db, { dir, keep: 2, now: new Date('2026-01-03T00:00:00Z') });
  assert.equal(first.created, true);
  assert.equal(second.created, true);
  assert.equal(third.created, true);
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.db'));
  assert.equal(files.length, 2);
  assert.ok(files.includes('memory-2026-01-03.db'));
  assert.ok(files.includes('memory-2026-01-02.db'));
  assert.ok(!files.includes('memory-2026-01-01.db'));
});

test('same-day backup is not duplicated', async () => {
  const dir = tempDir('echoes-backups-');
  const now = new Date('2026-02-01T00:00:00Z');
  assert.equal((await backupDatabase(db, { dir, keep: 7, now })).created, true);
  assert.equal((await backupDatabase(db, { dir, keep: 7, now })).created, false);
  assert.equal(fs.readdirSync(dir).length, 1);
});

test.after(async () => db.close());

test('backfillGists fills legacy rows without touching updated_at', async () => {
  const body = [
    'Release images are built once on a tag and promoted unchanged through staging and production.',
    'The deploy key lives in the vault and never in the repository.',
    'Roll back with the previous image tag when the health check fails.',
    'Ask before promoting a hotfix directly to production.',
  ].join(' ');
  const { memory } = await addMemory(db, { body, title: 'Backfill target', scope: 'global', importance: 0.4 });
  await db.prepare('UPDATE memories SET gist = NULL WHERE id = ?').run(memory.id);
  const before = await db.prepare('SELECT updated_at FROM memories WHERE id = ?').get(memory.id);

  const dry = await backfillGists(db, { dryRun: true });
  assert.ok(dry.eligible >= 1);
  assert.equal(dry.updated, 0);
  assert.equal((await db.prepare('SELECT gist FROM memories WHERE id = ?').get(memory.id)).gist, null);

  const applied = await backfillGists(db, {});
  assert.ok(applied.updated >= 1);
  const after = await db.prepare('SELECT gist, updated_at FROM memories WHERE id = ?').get(memory.id);
  assert.ok(after.gist);
  assert.equal(after.updated_at, before.updated_at);
});
