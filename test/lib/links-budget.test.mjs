import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, linkMemories } = await import('../../lib/store.mjs');
const { proposeEdge, countProposed, edgeCoverage } = await import('../../lib/links.mjs');
const { buildSessionStartContext } = await import('../../lib/inject.mjs');
const { loadConfig } = await import('../../lib/config.mjs');
const { callTool } = await import('../../server/tools.mjs');

const db = await openDatabase();
const projectId = 'linkbudget001';

async function seed(body) {
  const { memory } = await addMemory(db, { body, kind: 'fact', scope: 'project', projectId });
  return memory;
}

test('a node cannot grow past the degree limit', async () => {
  const hub = await seed('Hub memory for the degree test.');
  const spokes = [];
  for (let index = 0; index < 8; index += 1) {
    spokes.push(await seed(`Spoke ${index} about the hub topic.`));
  }
  for (const spoke of spokes) {
    await linkMemories(db, hub.id, spoke.id, 'relates_to', { why: 'both describe the same hub topic' });
  }

  await assert.rejects(
    () => linkMemories(db, hub.id, spokes[0].id, 'relates_to', { why: 'one more edge on an already busy node' }),
    /link budget: .*signed edges/,
  );
});

test('an actor cannot sign a burst of edges in one window', async () => {
  const config = loadConfig();
  const limit = Number(config.links.maxPerWindow);
  const nodes = [];
  for (let index = 0; index < limit + 2; index += 1) nodes.push(await seed(`Burst node ${index}.`));

  let signed = 0;
  let failure = null;
  for (let index = 0; index < limit + 1; index += 1) {
    try {
      await linkMemories(db, nodes[index].id, nodes[index + 1].id, 'relates_to', {
        why: 'part of the same burst chain',
        actor: 'burst-actor',
      });
      signed += 1;
    } catch (error) {
      failure = error;
      break;
    }
  }

  assert.ok(signed > 0, 'the first edges must land');
  assert.ok(failure, 'the burst must hit the window limit');
  assert.match(failure.message, /link budget: burst-actor signed/);
});

test('a link without a reason becomes a proposal, not an edge', async () => {
  const left = await seed('Proposal source memory.');
  const right = await seed('Proposal target memory.');
  await linkMemories(db, left.id, right.id, 'relates_to', { why: '' });

  const listed = await callTool('memory', { action: 'links', origin: 'proposed', limit: 50 });
  assert.ok(listed.edges.some((edge) => edge.src === left.id && edge.dst === right.id));
  assert.ok(await countProposed(db) >= 1);
});

test('the session-start block announces pending proposals', async () => {
  const started = await buildSessionStartContext(db, {
    projectId,
    config: loadConfig(),
  });
  assert.ok(started.context.includes('<link_review pending='), 'the nudge must name the queue');
  assert.ok(started.context.includes('link_accept') || started.context.includes('memory(action="links"'));
});

test('accepting a proposal through the tool turns it into a traversable edge', async () => {
  const left = await seed('Acceptable link left.');
  const right = await seed('Acceptable link right.');
  await proposeEdge(db, { src: left.id, dst: right.id, note: 'the same rollout is described in both', by: 'agent' });

  const accepted = await callTool('memory', { action: 'link_accept', from_id: left.id, to_id: right.id });
  assert.equal(accepted.origin, 'curated');

  const coverage = await edgeCoverage(db, { projectId });
  assert.ok(coverage.covered >= 2);
});
