import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { searchMemories, ftsQuery } = await import('../../lib/search.mjs');

const db = await openDatabase();
const projectId = '111122223333';

async function add(body, title, extra = {}) {
  return (await addMemory(db, { body, title, scope: 'project', projectId, ...extra })).memory;
}

test('ftsQuery produces a safe quoted expression', () => {
  assert.equal(ftsQuery('docker "compose"'), '"docker" OR "compose"');
  assert.equal(ftsQuery('a (b)'), null);
  assert.equal(ftsQuery('%%%'), null);
});

test('finds memories by keyword', async () => {
  const memory = await add('Deployment uses Docker Compose in /srv/app.', 'Deploy stack');
  const results = await searchMemories(db, { query: 'docker compose', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Cyrillic text', async () => {
  const memory = await add('Пользователь предпочитает тёмную тему в терминале.', 'Тёмная тема');
  const results = await searchMemories(db, { query: 'тёмную тему', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('does not leak memories across projects', async () => {
  await add('Only for project one.', 'P1');
  const results = await searchMemories(db, { query: 'only for project', projectId: '999999999999' });
  assert.equal(results.length, 0);
});

test('handles arbitrary punctuation without throwing', async () => {
  await assert.doesNotReject(async () => searchMemories(db, { query: 'docker "compose" OR (x*', projectId }));
  await assert.doesNotReject(async () => searchMemories(db, { query: '%%%', projectId }));
});

test('finds identifiers containing underscores and digits', async () => {
  const memory = await add('Configuration key is acme_internal_42.', 'Config key');
  const results = await searchMemories(db, { query: 'acme_internal_42', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Chinese two-character and longer substrings', async () => {
  const short = await add('部署使用 Docker Compose，配置文件在 /srv/app。', '部署配置');
  const long = await add('数据库连接池大小设置为 20。', '数据库配置');

  const shortResults = await searchMemories(db, { query: '部署', projectId });
  assert.ok(shortResults.some((result) => result.memory.id === short.id));

  const longResults = await searchMemories(db, { query: '数据库连接', projectId });
  assert.ok(longResults.some((result) => result.memory.id === long.id));
});

test('finds Chinese in mixed Latin and CJK queries', async () => {
  const memory = await add('部署使用 Docker Compose，配置文件在 /srv/app。', '部署配置');
  const results = await searchMemories(db, { query: 'Docker 部署', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Russian inflected forms through character grams', async () => {
  const memory = await add('Пользователь предпочитает тёмную тему в терминале.', 'Тёмная тема');
  const results = await searchMemories(db, { query: 'тёмную тему', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds English morphology through the LIKE fallback', async () => {
  const memory = await add('Deployment uses Docker Compose in /srv/app.', 'Deploy stack');
  const results = await searchMemories(db, { query: 'deploy', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('high-importance recent memory outranks older low-importance one', async () => {
  const weak = await add('Redis cache detail weak.', 'Weak', { importance: 0.2 });
  const strong = await add('Redis cache detail strong.', 'Strong', { importance: 0.95 });
  await db.prepare("UPDATE memories SET updated_at = '2020-01-01T00:00:00.000Z', created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(weak.id);
  const results = await searchMemories(db, { query: 'redis cache detail', projectId });
  assert.equal(results[0].memory.id, strong.id);
});

test.after(async () => db.close());

test('graph support promotes memories tied to confirmed neighbours', async () => {
  const anchor = await add('Release pipeline anchor.', 'Release anchor', { importance: 0.9, pinned: true });
  const linked = await add('Deployment uses Docker Compose in /srv/app alpha.', 'Deploy alpha', { importance: 0.4 });
  const plain = await add('Deployment uses Docker Compose in /srv/app beta.', 'Deploy beta', { importance: 0.42 });
  const { linkMemories } = await import('../../lib/store.mjs');
  await linkMemories(db, linked.id, anchor.id, 'derived_from');

  const boosted = await searchMemories(db, { query: 'deployment docker compose srv app', projectId, limit: 10 });
  const boostedLinked = boosted.find((entry) => entry.memory.id === linked.id);
  assert.ok(boostedLinked.support > 0);
  const position = (rows, id) => rows.findIndex((entry) => entry.memory.id === id);
  assert.ok(position(boosted, linked.id) >= 0 && position(boosted, plain.id) >= 0);
  assert.ok(position(boosted, linked.id) < position(boosted, plain.id));

  const base = await searchMemories(db, {
    query: 'deployment docker compose srv app',
    projectId,
    limit: 10,
    graphBoost: false,
  });
  assert.equal(base.find((entry) => entry.memory.id === linked.id).support, 0);
  assert.ok(position(base, plain.id) < position(base, linked.id));
});
