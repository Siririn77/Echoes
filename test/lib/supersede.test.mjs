import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories, supersedeMemory, updateMemory } = await import('../../lib/store.mjs');
const { searchMemories } = await import('../../lib/search.mjs');
const { embedMemory } = await import('../../lib/embeddings.mjs');

const projectId = '111122223333';
const otherProject = '999988887777';

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => resolve(raw));
  });
}

test('a superseded target is hidden from search and visible only with includeInactive', async () => {
  const db = await openDatabase(':memory:');
  try {
    const old = await addMemory(db, { body: 'deploy uses rsync scripts.', title: 'legacy deploy', scope: 'project', projectId, dedupe: false });
    const fresh = await addMemory(db, { body: 'deploy uses GitOps.', title: 'deploy pipeline', scope: 'project', projectId, dedupe: false });
    await linkMemories(db, fresh.memory.id, old.memory.id, 'supersedes');
    const hidden = await searchMemories(db, { query: 'deploy', projectId });
    assert.ok(!hidden.some((entry) => entry.memory.id === old.memory.id), 'the superseded memory is not returned');
    assert.ok(hidden.some((entry) => entry.memory.id === fresh.memory.id));
    const history = await searchMemories(db, { query: 'deploy', projectId, includeInactive: true });
    assert.ok(history.some((entry) => entry.memory.id === old.memory.id), 'includeInactive shows the history');
  } finally {
    await db.close();
  }
});

test('a supersede link does not leak into another project', async () => {
  const db = await openDatabase(':memory:');
  try {
    const kept = await addMemory(db, { body: 'deploy uses rsync scripts.', title: 'legacy deploy', scope: 'project', projectId, dedupe: false });
    const elsewhere = await addMemory(db, { body: 'deploy uses GitOps.', title: 'deploy pipeline', scope: 'project', projectId: otherProject, dedupe: false });
    await linkMemories(db, elsewhere.memory.id, kept.memory.id, 'supersedes');
    const results = await searchMemories(db, { query: 'deploy', projectId });
    assert.ok(results.some((entry) => entry.memory.id === kept.memory.id), 'another project cannot supersede this one');
  } finally {
    await db.close();
  }
});

test('a superseded long body cannot be resurrected by its chunks', async () => {
  const embedder = await listen(async (request, response) => {
    const body = JSON.parse(await readBody(request));
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      data: inputs.map((input, index) => ({ index, embedding: input.includes('450 ms') ? [1, 0, 0] : [0.55, 0.835, 0] })),
    }));
  });
  const db = await openDatabase(':memory:');
  const config = { enabled: true, provider: 'openai', url: embedder.url, model: 'fake', minSimilarity: 0, scanLimit: 100 };
  try {
    const filler = 'Incident reviews are written within two business days. The service keeps its runbook in the operations repository. Owners rotate every week. ';
    const old = await addMemory(db, { body: `The search migration timeout is 450 ms. ${filler.repeat(8)}`, title: 'search operations handbook', scope: 'global', dedupe: false });
    const fresh = await addMemory(db, { body: 'The search migration timeout is revised every quarter.', title: 'migration policy', scope: 'global', dedupe: false });
    await linkMemories(db, fresh.memory.id, old.memory.id, 'supersedes');
    for (const memory of await db.prepare('SELECT * FROM memories').all()) {
      await embedMemory(db, { id: memory.id, title: memory.title, body: memory.body }, config);
    }
    const chunks = await db.prepare('SELECT COUNT(*) AS n FROM embedding_chunks WHERE memory_id = ? AND model = ?').get(old.memory.id, 'fake');
    assert.ok(Number(chunks.n) > 0, 'the old memory has chunk vectors');
    const results = await searchMemories(db, { query: 'what is the search migration timeout', embeddings: config, limit: 5 });
    assert.ok(!results.some((entry) => entry.memory.id === old.memory.id), 'no chunk of a superseded memory can come back');
  } finally {
    await db.close();
    embedder.server.close();
  }
});

test('a chain through an inactive intermediate stays hidden while its root is active', async () => {
  const db = await openDatabase(':memory:');
  try {
    const root = await addMemory(db, { body: 'root rule alpha.', title: 'root alpha', scope: 'global', dedupe: false });
    const middle = await addMemory(db, { body: 'middle rule beta.', title: 'middle beta', scope: 'global', dedupe: false });
    const deep = await addMemory(db, { body: 'deep rule gamma.', title: 'deep gamma', scope: 'global', dedupe: false });
    await updateMemory(db, middle.memory.id, { status: 'superseded' }, { actor: 'test' });
    await linkMemories(db, root.memory.id, middle.memory.id, 'supersedes');
    await linkMemories(db, middle.memory.id, deep.memory.id, 'supersedes');
    const hidden = await searchMemories(db, { query: 'deep rule gamma' });
    assert.ok(!hidden.some((entry) => entry.memory.id === deep.memory.id), 'the end of the chain is hidden');
    const history = await searchMemories(db, { query: 'deep rule gamma', includeInactive: true });
    assert.ok(history.some((entry) => entry.memory.id === deep.memory.id), 'the chain is still in the history');
  } finally {
    await db.close();
  }
});

test('supersedeMemory marks the old memory, records the link and the event', async () => {
  const db = await openDatabase(':memory:');
  try {
    const old = await addMemory(db, { body: 'deploy uses rsync scripts.', title: 'legacy deploy', scope: 'global', dedupe: false });
    const fresh = await addMemory(db, { body: 'deploy uses GitOps.', title: 'deploy pipeline', scope: 'global', dedupe: false });
    const result = await supersedeMemory(db, old.memory.id, fresh.memory.id, { actor: 'test' });
    assert.equal(result.superseded, old.memory.id);
    const row = await db.prepare('SELECT status, valid_to FROM memories WHERE id = ?').get(old.memory.id);
    assert.equal(row.status, 'superseded');
    assert.ok(row.valid_to);
    const link = await db.prepare("SELECT * FROM links WHERE src = ? AND dst = ? AND relation = 'supersedes'").get(fresh.memory.id, old.memory.id);
    assert.ok(link, 'the supersedes link exists');
    const event = await db.prepare("SELECT * FROM events WHERE memory_id = ? AND action = 'supersede'").get(old.memory.id);
    assert.ok(event, 'the supersede event exists');
    await assert.rejects(() => supersedeMemory(db, old.memory.id, old.memory.id), /with itself/);
    await assert.rejects(() => supersedeMemory(db, 'M:missing', fresh.memory.id), /not found/);
  } finally {
    await db.close();
  }
});

test('the database refuses two active memories on one key', async () => {
  const db = await openDatabase(':memory:');
  try {
    const fresh = await addMemory(db, { body: 'use pnpm.', title: 'package manager', scope: 'global', key: 'pkg.manager', dedupe: false });
    const old = await addMemory(db, { body: 'use npm.', title: 'package manager (old)', scope: 'global', key: 'pkg.manager.legacy', dedupe: false });
    await supersedeMemory(db, old.memory.id, fresh.memory.id, { actor: 'test' });
    const row = await db.prepare('SELECT status FROM memories WHERE id = ?').get(old.memory.id);
    assert.equal(row.status, 'superseded');
    const now = new Date().toISOString();
    await assert.rejects(() => db.prepare(`INSERT INTO memories (id, scope, kind, title, body, owner, visibility, importance, confidence, status,
        pinned, tags, meta, content_hash, created_at, updated_at, trust, suspicious, slot_key, injected_count, expanded_count, protected, success_count, failure_count)
      VALUES ('M:0000000000aa', 'global', 'fact', 'third holder', 'yarn', 'local', 'private', 0.5, 0.8, 'active',
        0, '[]', '{}', 'hash-slot-third', ?, ?, 'agent', 0, 'pkg.manager', 0, 0, 0, 0, 0)`).run(now, now), /UNIQUE/);
  } finally {
    await db.close();
  }
});

test('linkMemories with apply marks the target superseded', async () => {
  const db = await openDatabase(':memory:');
  try {
    const old = await addMemory(db, { body: 'deploy uses rsync scripts.', title: 'legacy deploy', scope: 'global', dedupe: false });
    const fresh = await addMemory(db, { body: 'deploy uses GitOps.', title: 'deploy pipeline', scope: 'global', dedupe: false });
    await linkMemories(db, fresh.memory.id, old.memory.id, 'supersedes', { apply: true, actor: 'test' });
    const row = await db.prepare('SELECT status FROM memories WHERE id = ?').get(old.memory.id);
    assert.equal(row.status, 'superseded');
    const results = await searchMemories(db, { query: 'deploy' });
    assert.ok(!results.some((entry) => entry.memory.id === old.memory.id));
  } finally {
    await db.close();
  }
});
