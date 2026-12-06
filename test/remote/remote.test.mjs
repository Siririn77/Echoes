import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDatabase } from '../../lib/db/index.mjs';
import { DEFAULT_CONFIG } from '../../lib/config.mjs';
import {
  addMemory,
  updateMemory,
  deleteMemory,
  getMemories,
  listMemories,
  memoryStats,
  importMemory,
  recordOutcome,
} from '../../lib/store.mjs';
import { searchMemories } from '../../lib/search.mjs';
import { buildSessionStartContext, buildPromptContext } from '../../lib/inject.mjs';
import { saveProfile, profileStatus } from '../../lib/profile.mjs';
import { saveHandoff, readHandoff } from '../../lib/handoff.mjs';
import { saveProjectMap, readProjectMap } from '../../lib/project-map.mjs';

const BACKENDS = [
  { name: 'PostgreSQL', driver: 'postgres', env: 'ECHOES_TEST_PG_URL' },
  { name: 'CockroachDB', driver: 'postgres', env: 'ECHOES_TEST_COCKROACH_URL' },
  { name: 'YugabyteDB', driver: 'postgres', env: 'ECHOES_TEST_YUGABYTE_URL' },
  { name: 'MySQL', driver: 'mysql', env: 'ECHOES_TEST_MYSQL_URL' },
  { name: 'MariaDB', driver: 'mariadb', env: 'ECHOES_TEST_MARIADB_URL' },
  { name: 'libSQL', driver: 'libsql', env: 'ECHOES_TEST_LIBSQL_URL', tokenEnv: 'ECHOES_TEST_LIBSQL_TOKEN' },
];

async function cleanup(db, { ids, sessionId }) {
  for (const id of ids) {
    await db.prepare('DELETE FROM events WHERE memory_id = ?').run(id);
    await db.prepare('DELETE FROM links WHERE src = ? OR dst = ?').run(id, id);
    await db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  }
  await db.prepare('DELETE FROM injections WHERE session_id = ?').run(sessionId);
}

for (const backend of BACKENDS) {
  const url = process.env[backend.env];
  test(`${backend.name} storage backend`, { skip: !url ? `set ${backend.env} to run this test` : false }, async () => {
    const authToken = backend.tokenEnv ? process.env[backend.tokenEnv] : undefined;
    const db = await openDatabase({ driver: backend.driver, url, authToken });
    const token = crypto.randomBytes(6).toString('hex');
    const projectId = crypto.randomBytes(6).toString('hex');
    const sessionId = `remote-test-${token}`;
    const slotKey = `test.slot.${token}`;
    const ids = new Set();
    const config = { ...DEFAULT_CONFIG, secondaryLimit: 50, promptTopK: 5 };
    const remember = (memory) => {
      ids.add(memory.id);
      return memory;
    };
    try {
      const main = remember((await addMemory(db, {
        body: `Test ${token}: the user prefers pnpm and asks to avoid npm.`,
        title: `Test ${token} package manager`,
        kind: 'preference',
        scope: 'global',
        importance: 0.95,
        pinned: true,
      })).memory);

      const chinese = remember((await addMemory(db, {
        body: `测试 ${token}：部署使用 Docker Compose，配置文件在 /srv/app。`,
        title: `测试 ${token} 部署配置`,
        scope: 'project',
        projectId,
        importance: 0.6,
      })).memory);

      const latin = remember((await addMemory(db, {
        body: `Test ${token}: Terraform state lives in the acme-tf S3 bucket.`,
        title: `Test ${token} Terraform state`,
        scope: 'project',
        projectId,
        importance: 0.5,
      })).memory);

      const slot = remember((await addMemory(db, {
        body: `Test ${token}: use pnpm for this repository.`,
        title: `Test ${token} package manager slot`,
        key: slotKey,
        scope: 'project',
        projectId,
      })).memory);

      assert.equal(main.scope, 'global');
      assert.equal(chinese.scope, `project:${projectId}`);

      const chineseResults = await searchMemories(db, { query: '部署', projectId });
      assert.ok(chineseResults.some((row) => row.memory.id === chinese.id), 'Chinese search failed');

      const latinResults = await searchMemories(db, { query: `Test ${token} Terraform`, projectId });
      assert.ok(latinResults.some((row) => row.memory.id === latin.id), 'Latin search failed');

      const prompt = await buildPromptContext(db, {
        sessionId,
        projectId,
        projectName: 'RemoteDemo',
        prompt: `where does Test ${token} terraform state live?`,
        config,
      });
      assert.ok(prompt.context?.includes(latin.id), 'prompt injection failed');

      const session = await buildSessionStartContext(db, {
        sessionId,
        projectId,
        projectName: 'RemoteDemo',
        config,
      });
      assert.ok(session.context.includes(main.body), 'main memory missing');
      assert.ok(session.context.includes(`${chinese.id} — ${chinese.title}`), 'secondary memory missing');
      assert.ok(session.context.includes('<project_scope name="RemoteDemo">'));

      const replaced = await addMemory(db, {
        body: `Test ${token}: use yarn for this repository.`,
        title: `Test ${token} package manager slot`,
        key: slotKey,
        scope: 'project',
        projectId,
      });
      assert.equal(replaced.replaced, slot.id, 'typed slot did not replace in place');

      const importedId = `M:${crypto.randomBytes(6).toString('hex')}`;
      const imported = await importMemory(db, {
        id: importedId,
        body: `Test ${token}: imported through the remote adapter.`,
        title: `Test ${token} imported`,
        scope: 'project',
        projectId,
        trust: 'import',
      });
      assert.equal(imported.imported, true);
      ids.add(importedId);

      const superseded = remember((await addMemory(db, {
        body: `Test ${token}: auth uses localStorage tokens.`,
        title: `Test ${token} auth v1`,
        scope: 'project',
        projectId,
      })).memory);
      const fresh = remember((await addMemory(db, {
        body: `Test ${token}: auth uses httpOnly cookies.`,
        title: `Test ${token} auth v2`,
        scope: 'project',
        projectId,
      })).memory);
      const updated = await updateMemory(db, fresh.id, {}, { supersedes: [superseded.id] });
      assert.deepEqual(updated.superseded, [superseded.id]);
      assert.equal((await getMemories(db, [superseded.id]))[0].status, 'superseded');

      const profile = await saveProfile(db, {
        user: `Test ${token}: staff engineer.`,
        agent: `Test ${token}: concise assistant.`,
        workstyle: `Test ${token}: direct answers.`,
      });
      profile.saved.forEach((entry) => ids.add(entry.id));
      assert.equal(profile.complete, true);
      assert.equal((await profileStatus(db)).complete, true);

      const map = await saveProjectMap(db, {
        projectId,
        body: `# Project map ${token}\n## Layout\nsrc/ — entry points`,
      });
      ids.add(map.memory.id);
      assert.equal(map.memory.key, 'project.map');
      assert.equal((await readProjectMap(db, { projectId })).memory.id, map.memory.id);

      const handoff = await saveHandoff(db, {
        projectId,
        body: `Goal: finish ${token}.\nNext: run tests.`,
      });
      ids.add(handoff.memory.id);
      assert.equal((await readHandoff(db, { projectId })).memory.id, handoff.memory.id);

      const lesson = remember((await addMemory(db, {
        body: `Test ${token}: the first retry failed before the cache was cleared.`,
        title: `Test ${token} lesson`,
        kind: 'lesson',
        scope: 'project',
        projectId,
        importance: 0.5,
      })).memory);
      await recordOutcome(db, main.id, { outcome: 'success', note: 'helped' });
      await recordOutcome(db, lesson.id, { outcome: 'failure', note: 'misled' });
      assert.equal((await getMemories(db, [main.id]))[0].successCount, 1);
      assert.equal((await getMemories(db, [lesson.id]))[0].failureCount, 1);

      const session2 = await buildSessionStartContext(db, {
        sessionId,
        projectId,
        projectName: 'RemoteDemo',
        config,
      });
      assert.ok(session2.context.includes('<project_map'), 'project map was not injected');
      assert.ok(session2.context.includes(`src/ — entry points`), 'project map body missing');
      assert.ok(session2.context.includes('<session_handoff'), 'handoff was not injected');
      assert.ok(session2.context.includes(`Goal: finish ${token}.`), 'handoff body missing');
      assert.ok(session2.context.includes(`Test ${token}: staff engineer.`), 'profile was not injected');

      const listed = await listMemories(db, { projectId, status: 'active', limit: 100 });
      assert.ok(listed.some((row) => row.id === fresh.id));
      assert.ok(listed.every((row) => row.scope === `project:${projectId}` || row.scope === 'global'));

      await deleteMemory(db, fresh.id);
      assert.equal((await getMemories(db, [fresh.id]))[0].status, 'deleted');

      const stats = await memoryStats(db);
      assert.ok(stats.total >= 4, `unexpected total ${stats.total}`);
      assert.equal(stats.driver, backend.driver);

      const info = await db.info();
      const expectedDialect = backend.driver === 'postgres'
        ? 'postgres'
        : backend.driver === 'libsql' ? 'sqlite' : 'mysql';
      assert.equal(info.dialect, expectedDialect);
    } finally {
      try {
        await cleanup(db, { ids: [...ids], sessionId });
      } catch {}
      await db.close();
    }
  });
}
