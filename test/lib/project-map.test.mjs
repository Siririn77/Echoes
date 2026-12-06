import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const {
  saveProjectMap,
  readProjectMap,
  clearProjectMap,
  isCodePath,
  projectMapNudge,
  projectMapUpdateNudge,
} = await import('../../lib/project-map.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

after(async () => db.close());

test('saves and reads a compact project map', async () => {
  const saved = await saveProjectMap(db, {
    projectId,
    body: '# Project map\n## Layout\nlib/ — core\n## Commands\nnpm test',
  });
  assert.match(saved.memory.id, /^M:/);
  assert.equal(saved.memory.key, 'project.map');
  assert.equal(saved.memory.scope, `project:${projectId}`);
  assert.equal(saved.memory.pinned, true);
  assert.equal(saved.memory.protected, true);

  const read = await readProjectMap(db, { projectId });
  assert.equal(read.memory.id, saved.memory.id);
  assert.equal(read.memory.body.includes('lib/ — core'), true);
  assert.equal(read.stale, false);
});

test('saving again updates the same slot', async () => {
  const before = await readProjectMap(db, { projectId });
  const saved = await saveProjectMap(db, { projectId, body: '# Project map v2' });
  assert.equal(saved.memory.id, before.memory.id);
  assert.equal((await readProjectMap(db, { projectId })).memory.body, '# Project map v2');
});

test('staleness is based on updated_at', async () => {
  const row = await db.prepare("SELECT id FROM memories WHERE slot_key = 'project.map' AND status = 'active'").get();
  await db.prepare("UPDATE memories SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
  assert.equal((await readProjectMap(db, { projectId, staleDays: 30 })).stale, true);
});

test('an expired map is not returned', async () => {
  const row = await db.prepare("SELECT id FROM memories WHERE slot_key = 'project.map' AND status = 'active'").get();
  await db.prepare("UPDATE memories SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(row.id);
  assert.equal(await readProjectMap(db, { projectId }), null);
});

test('clear soft-deletes the slot', async () => {
  await saveProjectMap(db, { projectId, body: '# Project map reset' });
  const before = await readProjectMap(db, { projectId });
  const cleared = await clearProjectMap(db, { projectId });
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.id, before.memory.id);
  assert.equal(await readProjectMap(db, { projectId }), null);
});

test('distinguishes code from prose paths', () => {
  assert.equal(isCodePath('src/app.js'), true);
  assert.equal(isCodePath('src/config.yaml'), true);
  assert.equal(isCodePath('README.md'), false);
  assert.equal(isCodePath('docs/design.txt'), false);
});

test('nudges mention the map and escape injected tags', () => {
  assert.match(projectMapNudge(), /<project_map_required>/);
  assert.match(projectMapNudge(), /entry points/);
  assert.ok(!projectMapNudge().includes('non-code'));
  const nudge = projectMapUpdateNudge(['src/app.js', 'src/<evil>.ts']);
  assert.match(nudge, /<project_map_update>/);
  assert.match(nudge, /src\/app\.js/);
  assert.ok(!nudge.includes('<evil>'));
  assert.match(nudge, /&lt;evil&gt;/);
});
