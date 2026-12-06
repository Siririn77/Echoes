import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { searchMemories, ftsQuery } = await import('../../lib/search.mjs');

const db = openDatabase();
const projectId = '111122223333';

function add(body, title, extra = {}) {
  return addMemory(db, { body, title, scope: 'project', projectId, ...extra }).memory;
}

test('ftsQuery produces a safe quoted expression', () => {
  assert.equal(ftsQuery('docker "compose"'), '"docker" OR "compose"');
  assert.equal(ftsQuery('a (b)'), null);
  assert.equal(ftsQuery('%%%'), null);
});

test('finds memories by keyword', () => {
  const memory = add('Deployment uses Docker Compose in /srv/app.', 'Deploy stack');
  const results = searchMemories(db, { query: 'docker compose', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Cyrillic text', () => {
  const memory = add('Пользователь предпочитает тёмную тему в терминале.', 'Тёмная тема');
  const results = searchMemories(db, { query: 'тёмную тему', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('does not leak memories across projects', () => {
  add('Only for project one.', 'P1');
  const results = searchMemories(db, { query: 'only for project', projectId: '999999999999' });
  assert.equal(results.length, 0);
});

test('handles arbitrary punctuation without throwing', () => {
  assert.doesNotThrow(() => searchMemories(db, { query: 'docker "compose" OR (x*', projectId }));
  assert.doesNotThrow(() => searchMemories(db, { query: '%%%', projectId }));
});

test('finds identifiers containing underscores and digits', () => {
  const memory = add('Configuration key is acme_internal_42.', 'Config key');
  const results = searchMemories(db, { query: 'acme_internal_42', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Chinese two-character and longer substrings', () => {
  const short = add('部署使用 Docker Compose，配置文件在 /srv/app。', '部署配置');
  const long = add('数据库连接池大小设置为 20。', '数据库配置');

  const shortResults = searchMemories(db, { query: '部署', projectId });
  assert.ok(shortResults.some((result) => result.memory.id === short.id));

  const longResults = searchMemories(db, { query: '数据库连接', projectId });
  assert.ok(longResults.some((result) => result.memory.id === long.id));
});

test('finds Chinese in mixed Latin and CJK queries', () => {
  const memory = add('部署使用 Docker Compose，配置文件在 /srv/app。', '部署配置');
  const results = searchMemories(db, { query: 'Docker 部署', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds Russian inflected forms through character grams', () => {
  const memory = add('Пользователь предпочитает тёмную тему в терминале.', 'Тёмная тема');
  const results = searchMemories(db, { query: 'тёмную тему', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('finds English morphology through the LIKE fallback', () => {
  const memory = add('Deployment uses Docker Compose in /srv/app.', 'Deploy stack');
  const results = searchMemories(db, { query: 'deploy', projectId });
  assert.ok(results.some((result) => result.memory.id === memory.id));
});

test('high-importance recent memory outranks older low-importance one', () => {
  const weak = add('Redis cache detail weak.', 'Weak', { importance: 0.2 });
  const strong = add('Redis cache detail strong.', 'Strong', { importance: 0.95 });
  db.prepare("UPDATE memories SET updated_at = '2020-01-01T00:00:00.000Z', created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(weak.id);
  const results = searchMemories(db, { query: 'redis cache detail', projectId });
  assert.equal(results[0].memory.id, strong.id);
});

test.after(() => db.close());
