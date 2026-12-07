import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, listMemories } = await import('../../lib/store.mjs');
const { recordEpisode, listEpisodes } = await import('../../lib/episodes.mjs');
const { runMemoryCycle } = await import('../../lib/cycle.mjs');
const { DEFAULT_CONFIG } = await import('../../lib/config.mjs');
const { listEdges } = await import('../../lib/links.mjs');

const db = await openDatabase();
const projectId = 'cycle001';

test('the cycle distils raw episodes into memories and marks them done', async () => {
  await recordEpisode(db, {
    sessionId: 'sess-cycle',
    projectId,
    userPrompt: 'We decided to use pnpm instead of npm for this repo.',
  });
  await recordEpisode(db, {
    sessionId: 'sess-cycle',
    projectId,
    userPrompt: 'Remember that the staging host runs Podman.',
  });

  const report = await runMemoryCycle(db, {
    config: { ...DEFAULT_CONFIG, linksSuggest: false },
    projectId,
    distill: true,
    graphify: false,
    maintain: false,
  });

  assert.equal(report.distilled.episodes, 2);
  assert.ok(report.distilled.memories >= 2, 'both prompts carry a rule candidate');

  const memories = await listMemories(db, { projectId });
  const bodies = memories.map((memory) => memory.body).join('\n');
  assert.match(bodies, /pnpm/);
  assert.match(bodies, /Podman/);

  const raw = await listEpisodes(db, { status: 'raw', limit: 10 });
  assert.equal(raw.length, 0, 'a distilled episode must leave the queue');
});

test('the cycle queues graph proposals without changing coverage', async () => {
  await addMemory(db, { body: 'Marina owns the payments service.', kind: 'fact', scope: 'project', projectId, tags: ['entity:Marina'] });
  await addMemory(db, { body: 'Marina reviews the rollout on Friday.', kind: 'fact', scope: 'project', projectId, tags: ['entity:Marina'] });

  const report = await runMemoryCycle(db, {
    config: { ...DEFAULT_CONFIG, linksSuggest: false },
    projectId,
    distill: false,
    graphify: true,
    maintain: false,
  });

  assert.ok(report.graph.proposed >= 1);
  assert.equal(report.graph.coverage.share, 0, 'proposals do not count as signed edges');

  const proposals = await listEdges(db, { origin: 'proposed', limit: 20 });
  assert.ok(proposals.some((edge) => edge.note.includes('Marina')));
});

test('a dry run reports what it would do and writes nothing', async () => {
  await recordEpisode(db, {
    sessionId: 'sess-dry',
    projectId,
    userPrompt: 'We decided to keep the backups on the object store.',
  });

  const before = (await listMemories(db, { projectId })).length;
  const report = await runMemoryCycle(db, {
    config: { ...DEFAULT_CONFIG, linksSuggest: false },
    projectId,
    dryRun: true,
    graphify: false,
    maintain: false,
  });

  assert.equal(report.dryRun, true);
  assert.equal(report.distilled.memories, 0);
  assert.equal((await listMemories(db, { projectId })).length, before);

  const raw = await listEpisodes(db, { status: 'raw', limit: 10 });
  assert.ok(raw.length >= 1, 'a dry run must not consume the queue');
});

test('the cycle reports elapsed seconds and the maintenance stage', async () => {
  const report = await runMemoryCycle(db, {
    config: { ...DEFAULT_CONFIG, linksSuggest: false },
    projectId,
    distill: false,
    graphify: false,
    maintain: true,
  });
  assert.ok(report.seconds >= 0);
  assert.ok(report.maintenance && typeof report.maintenance.decayed === 'number');
});

test('a model distiller can feed entities into the graph stage', async () => {
  const { recordEpisode: record } = await import('../../lib/episodes.mjs');
  await record(db, {
    sessionId: 'sess-llm',
    projectId: 'cycle-llm',
    userPrompt: 'Marina took over the payments migration from the vendor team.',
  });

  const report = await runMemoryCycle(db, {
    config: { ...DEFAULT_CONFIG, linksSuggest: false },
    projectId: 'cycle-llm',
    sessionId: 'sess-llm',
    distiller: async () => ([
      { body: 'Marina took over the payments migration.', title: 'Payments ownership', kind: 'fact', entities: ['Marina'], eventDate: null },
      { body: 'The vendor team left the payments migration.', title: 'Vendor handover', kind: 'fact', entities: ['Marina'], eventDate: null },
    ]),
    graphify: true,
    maintain: false,
  });

  assert.equal(report.distilled.memories, 2);
  assert.ok(report.graph.proposed >= 1, 'two memories sharing an entity must produce a proposal');
});
