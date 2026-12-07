import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory } = await import('../../lib/store.mjs');
const { extractFacts, decideFactUpdate, ingestFacts } = await import('../../lib/facts.mjs');

const db = await openDatabase();
const projectId = 'factproject1';

function chatReturning(...payloads) {
  const queue = [...payloads];
  return async () => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return typeof next === 'string' ? next : JSON.stringify(next);
  };
}

const factsConfig = {
  facts: { enabled: true, maxPerCall: 8, candidates: 5 },
};

test('extracts facts, trims junk entries and caps the list', async () => {
  const chat = chatReturning({
    facts: [
      { text: '  Alice owns the billing service.  ', entities: ['Alice', 'billing'], eventDate: '2025-03-04' },
      { text: '', entities: ['ignored'] },
      { text: 'The staging cluster runs in Frankfurt.', entities: 'not-an-array', eventDate: 'yesterday-ish' },
    ],
  });

  const facts = await extractFacts('anything', { chat, max: 8 });

  assert.equal(facts.length, 2);
  assert.equal(facts[0].text, 'Alice owns the billing service.');
  assert.deepEqual(facts[0].entities, ['Alice', 'billing']);
  assert.equal(facts[0].eventDate, '2025-03-04T00:00:00.000Z');
  assert.deepEqual(facts[1].entities, []);
  assert.equal(facts[1].eventDate, null, 'a date that does not parse must not be stored');
});

test('refuses to invent facts when the model answers garbage', async () => {
  const chat = chatReturning('sure! here are the facts: none');
  await assert.rejects(() => extractFacts('anything', { chat }), /no usable JSON/);
});

test('decides add, supersede and skip against stored candidates', async () => {
  const candidates = [{ id: 'aaaaaaaaaaaa', title: 'Owner', body: 'Alice owns billing.' }];

  const add = await decideFactUpdate({
    fact: { text: 'Bob owns search.' },
    candidates,
    chat: chatReturning({ action: 'add' }),
  });
  assert.deepEqual(add, { action: 'add', targetId: null });

  const supersede = await decideFactUpdate({
    fact: { text: 'Bob owns billing.' },
    candidates,
    chat: chatReturning({ action: 'supersede', target: 'aaaaaaaaaaaa' }),
  });
  assert.deepEqual(supersede, { action: 'supersede', targetId: 'aaaaaaaaaaaa' });

  await assert.rejects(
    () => decideFactUpdate({
      fact: { text: 'Bob owns billing.' },
      candidates,
      chat: chatReturning({ action: 'supersede', target: 'nope' }),
    }),
    /unknown memory/,
  );
});

test('writes facts with entity tags and the event date in valid_from', async () => {
  const chat = chatReturning({
    facts: [
      { text: 'Marina leads the payments migration.', entities: ['Marina'], eventDate: '2024-11-02' },
    ],
  });

  const summary = await ingestFacts(db, {
    text: 'Марина ведёт миграцию платежей.',
    projectId,
    sessionId: 'sess-1',
    chat,
    config: factsConfig,
  });

  assert.deepEqual(
    { extracted: summary.extracted, added: summary.added, superseded: summary.superseded, skipped: summary.skipped },
    { extracted: 1, added: 1, superseded: 0, skipped: 0 },
  );

  const row = await db.prepare("SELECT * FROM memories WHERE body = ?").get('Marina leads the payments migration.');
  assert.ok(row, 'the fact must exist');
  assert.equal(row.kind, 'fact');
  assert.equal(row.project_id, projectId);
  assert.equal(row.valid_from, '2024-11-02T00:00:00.000Z');
  assert.deepEqual(JSON.parse(row.tags), ['entity:Marina']);
});

test('superseding closes the old interval and keeps the old row', async () => {
  const { memory: old } = await addMemory(db, {
    body: 'The release train leaves on Tuesday.',
    kind: 'fact',
    scope: 'project',
    projectId,
  });

  const chat = chatReturning(
    { facts: [{ text: 'The release train leaves on Thursday.', entities: [], eventDate: null }] },
    { action: 'supersede', target: old.id },
  );

  const summary = await ingestFacts(db, {
    text: 'Релизный поезд теперь уезжает в четверг.',
    projectId,
    chat,
    config: factsConfig,
  });

  assert.equal(summary.superseded, 1);

  const closed = await db.prepare('SELECT * FROM memories WHERE id = ?').get(old.id);
  assert.equal(closed.status, 'superseded');
  assert.ok(closed.valid_to, 'the old fact must carry an end-of-validity');

  const fresh = await db.prepare("SELECT * FROM memories WHERE body = ?").get('The release train leaves on Thursday.');
  assert.equal(fresh.status, 'active');
});

test('skip writes nothing', async () => {
  const { memory: existing } = await addMemory(db, {
    body: 'The design review is on Friday morning.',
    kind: 'fact',
    scope: 'project',
    projectId,
  });

  const before = (await db.prepare('SELECT COUNT(*) AS c FROM memories').get()).c;
  const chat = chatReturning(
    { facts: [{ text: 'The design review is on Friday morning.', entities: [], eventDate: null }] },
    { action: 'skip', target: existing.id },
  );

  const summary = await ingestFacts(db, {
    text: 'Смотр дизайна в пятницу утром.',
    projectId,
    chat,
    config: factsConfig,
  });

  const after = (await db.prepare('SELECT COUNT(*) AS c FROM memories').get()).c;
  assert.equal(summary.skipped, 1);
  assert.equal(after, before, 'a skipped fact must not create a row');
});

test('a failing decision keeps the fact and reports the failure', async () => {
  const chat = chatReturning(
    { facts: [{ text: 'The on-call rotation changes in May.', entities: [], eventDate: null }] },
    new Error('gateway timeout'),
  );

  const summary = await ingestFacts(db, {
    text: 'Дежурства меняются в мае.',
    projectId,
    chat,
    config: factsConfig,
  });

  assert.equal(summary.added, 1);
  assert.match(summary.warnings[0], /decision failed: gateway timeout/);
});
