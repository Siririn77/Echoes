import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, listMemories } = await import('../../lib/store.mjs');
const { chooseKeeper, findNearDuplicate, proposeMerge } = await import('../../lib/dedupe.mjs');

const db = await openDatabase(':memory:');
let counter = 0;
const nextProject = () => `p${(counter += 1).toString(16).padStart(11, '0')}`;

test('merges a near duplicate into the existing memory', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'billing notes A',
    body: 'billing uses pnpm and Node.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'billing notes B',
    body: 'billing uses pnpm and Node.',
    scope: 'project',
    projectId,
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.mergedInto, first.memory.id);
  assert.equal(second.memory.id, first.memory.id);
  assert.ok(second.similarity >= 0.92);
  const rows = await listMemories(db, { status: 'active', scope: 'project', projectId });
  assert.equal(rows.length, 1);
});

test('merges tags, importance and records merged hashes', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'deploy notes',
    body: 'deploy runs through Helm chart 4.',
    scope: 'project',
    projectId,
    importance: 0.4,
    tags: ['deploy'],
  });
  const second = await addMemory(db, {
    title: 'deploy notes copy',
    body: 'deploy runs through Helm chart 4.',
    scope: 'project',
    projectId,
    importance: 0.9,
    tags: ['helm', 'deploy'],
  });
  assert.equal(second.deduplicated, true);
  assert.equal(second.memory.importance, 0.9);
  assert.deepEqual([...second.memory.tags].sort(), ['deploy', 'helm']);
  assert.equal(second.memory.meta.mergedHashes.length, 1);
  const events = await db.prepare("SELECT * FROM events WHERE memory_id = ? AND action = 'dedupe'").all(first.memory.id);
  assert.equal(events.length, 1);
});

test('does not merge distinct memories', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'billing deploy',
    body: 'billing deployment runs through Helm chart 1.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'search deploy',
    body: 'search deployment runs through a Kubernetes rollout.',
    scope: 'project',
    projectId,
  });
  assert.equal(second.deduplicated, false);
  assert.notEqual(second.memory.id, first.memory.id);
});

test('keeps numbered facts distinct', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'routine fact 0',
    body: 'routine project fact 0.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'routine fact 1',
    body: 'routine project fact 1.',
    scope: 'project',
    projectId,
  });
  assert.equal(second.deduplicated, false);
  assert.notEqual(second.memory.id, first.memory.id);
});

test('merges when the numbers match', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'chart note A',
    body: 'deploy uses Helm chart 4.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'chart note B',
    body: 'deploy uses Helm chart 4.',
    scope: 'project',
    projectId,
  });
  assert.equal(second.mergedInto, first.memory.id);
});

test('never merges into a pinned memory', async () => {
  const projectId = nextProject();
  const pinned = await addMemory(db, {
    title: 'pinned rule',
    body: 'always run the integration suite before release.',
    scope: 'project',
    projectId,
    pinned: true,
  });
  const second = await addMemory(db, {
    title: 'pinned rule copy',
    body: 'always run the integration suite before release.',
    scope: 'project',
    projectId,
  });
  assert.equal(second.deduplicated, false);
  assert.notEqual(second.memory.id, pinned.memory.id);
});

test('never merges a protected constraint into a fact', async () => {
  const projectId = nextProject();
  const rule = await addMemory(db, {
    title: 'package manager rule',
    body: 'use pnpm for every package operation.',
    kind: 'constraint',
    scope: 'project',
    projectId,
  });
  const fact = await addMemory(db, {
    title: 'package manager note',
    body: 'use pnpm for every package operation.',
    kind: 'fact',
    scope: 'project',
    projectId,
  });
  assert.equal(fact.deduplicated, false);
  assert.notEqual(fact.memory.id, rule.memory.id);
});

test('does not merge opposite polarity', async () => {
  const projectId = nextProject();
  const positive = await addMemory(db, {
    title: 'pnpm note',
    body: 'billing uses pnpm for packaging.',
    scope: 'project',
    projectId,
  });
  const negative = await addMemory(db, {
    title: 'pnpm note inverse',
    body: 'billing does not use pnpm for packaging.',
    scope: 'project',
    projectId,
  });
  assert.equal(negative.deduplicated, false);
  assert.notEqual(negative.memory.id, positive.memory.id);
});

test('respects scope and owner boundaries', async () => {
  const body = 'release uses the canary channel.';
  const left = await addMemory(db, {
    title: 'release left',
    body,
    scope: 'project',
    projectId: nextProject(),
  });
  const otherScope = await addMemory(db, {
    title: 'release right',
    body,
    scope: 'project',
    projectId: nextProject(),
  });
  assert.equal(otherScope.deduplicated, false);
  assert.notEqual(otherScope.memory.id, left.memory.id);

  const projectId = nextProject();
  const alice = await addMemory(db, {
    title: 'release alice',
    body,
    scope: 'project',
    projectId,
    owner: 'alice',
  });
  const bob = await addMemory(db, {
    title: 'release bob',
    body,
    scope: 'project',
    projectId,
    owner: 'bob',
  });
  assert.equal(bob.deduplicated, false);
  assert.notEqual(bob.memory.id, alice.memory.id);
});

test('warn mode reports a near duplicate without merging', async () => {
  const projectId = nextProject();
  await addMemory(db, {
    title: 'cache note',
    body: 'the cache lives in redis with a 15 minute ttl.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'cache note copy',
    body: 'the cache lives in redis with a 15 minute ttl.',
    scope: 'project',
    projectId,
    dedupe: 'warn',
  });
  assert.equal(second.deduplicated, false);
  assert.ok(second.warnings.some((warning) => warning.type === 'near_duplicate'));
});

test('off mode inserts even when the text is identical apart from the title', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'queue A',
    body: 'the queue uses sqs.',
    scope: 'project',
    projectId,
    dedupe: 'off',
  });
  const second = await addMemory(db, {
    title: 'queue B',
    body: 'the queue uses sqs.',
    scope: 'project',
    projectId,
    dedupe: 'off',
  });
  assert.equal(second.deduplicated, false);
  assert.notEqual(second.memory.id, first.memory.id);
});

test('threshold and minimum grams are configurable', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'storage note',
    body: 'uploads are stored in s3 under the media prefix.',
    scope: 'project',
    projectId,
  });
  const near = await findNearDuplicate(db, {
    title: 'storage note copy',
    body: 'uploads are stored in s3 under the media prefix.',
    scope: first.memory.scope,
    owner: first.memory.owner,
    config: { dedupe: { threshold: 1 } },
  });
  assert.equal(near, null);

  const short = await findNearDuplicate(db, {
    title: 'x',
    body: 'ok',
    scope: first.memory.scope,
    owner: first.memory.owner,
    config: { dedupe: { minGrams: 100 } },
  });
  assert.equal(short, null);
});

test('keeper ordering prefers protected, pinned, importance and recency', () => {
  const base = { protected: false, pinned: false, importance: 0.5, updatedAt: '2026-01-01T00:00:00.000Z' };
  assert.equal(chooseKeeper({ ...base, protected: true }, base).protected, true);
  assert.equal(chooseKeeper({ ...base, pinned: true }, base).pinned, true);
  assert.equal(chooseKeeper({ ...base, importance: 0.9 }, base).importance, 0.9);
  assert.equal(chooseKeeper({ ...base, updatedAt: '2026-02-01T00:00:00.000Z' }, base).updatedAt, '2026-02-01T00:00:00.000Z');
});

test('proposeMerge parses an OpenAI-compatible response', async () => {
  const proposal = await proposeMerge(
    { title: 'deploy A', body: 'deploy uses Helm.' },
    { title: 'deploy B', body: 'deploy uses Helm chart 2.' },
    {
      config: { dedupe: { llm: { enabled: true, provider: 'openai', url: 'https://example.test/v1', model: 'test' } } },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'proposal:\n{"title":"Deploy","body":"deploy uses Helm chart 2."}' } }],
        }),
      }),
    },
  );
  assert.deepEqual(proposal, { title: 'Deploy', body: 'deploy uses Helm chart 2.' });
});

test('does not merge templated facts about different services', async () => {
  const projectId = nextProject();
  await addMemory(db, {
    title: 'risk deployment',
    body: 'The risk deployment runs in namespace risk-prod on the shared-eu cluster.',
    scope: 'project',
    projectId,
  });
  const other = await addMemory(db, {
    title: 'auth deployment',
    body: 'The auth deployment runs in namespace auth-prod on the shared-eu cluster.',
    scope: 'project',
    projectId,
  });
  assert.equal(other.deduplicated, false);
});

test('does not merge the same sentence about different owners', async () => {
  const projectId = nextProject();
  await addMemory(db, {
    title: 'billing error budget',
    body: 'The billing error budget is owned by team core.',
    scope: 'project',
    projectId,
  });
  const other = await addMemory(db, {
    title: 'billing error budget',
    body: 'The billing error budget is owned by team risk.',
    scope: 'project',
    projectId,
  });
  assert.equal(other.deduplicated, false);
});

test('still merges a duplicate that differs only in case and punctuation', async () => {
  const projectId = nextProject();
  const first = await addMemory(db, {
    title: 'billing notes',
    body: 'Billing uses pnpm and Node.',
    scope: 'project',
    projectId,
  });
  const second = await addMemory(db, {
    title: 'billing notes copy',
    body: 'billing uses pnpm, and node!',
    scope: 'project',
    projectId,
  });
  assert.equal(second.mergedInto, first.memory.id);
});

test.after(async () => db.close());
