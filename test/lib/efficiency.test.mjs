import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../../scripts/test-helpers.mjs';

process.env.KIMI_CODE_HOME = tempDir();

const { openDatabase } = await import('../../lib/db.mjs');
const { addMemory, recordInjection, linkMemories } = await import('../../lib/store.mjs');
const { efficiencyReport, formatEfficiency } = await import('../../lib/efficiency.mjs');

const db = await openDatabase();
const projectId = 'aaaabbbbcccc';

const longBody = [
  'Release images are built once on a tag and promoted unchanged through staging and production.',
  'The deploy key lives in the vault and never in the repository.',
  'Roll back with the previous image tag when the health check fails.',
  'Ask before promoting a hotfix directly to production.',
].join(' ');
const long = (await addMemory(db, {
  body: longBody,
  title: 'Release pipeline',
  scope: 'project',
  projectId,
  importance: 0.6,
})).memory;
const short = (await addMemory(db, {
  body: 'Short fact.',
  title: 'Short fact',
  scope: 'project',
  projectId,
  importance: 0.5,
})).memory;
await linkMemories(db, long.id, short.id, 'relates_to');

await recordInjection(db, { sessionId: 's1', reason: 'session_start', ids: [long.id, short.id], bytes: 360 });
await recordInjection(db, { sessionId: 's1', reason: 'user_prompt', ids: [short.id], bytes: 72 });
await recordInjection(db, { sessionId: 's2', reason: 'session_start', ids: [short.id], bytes: 180 });
await db.prepare(`INSERT INTO injections(session_id, reason, memory_ids, bytes, prompt_hash, ts)
  VALUES ('s1', 'user_prompt', '[]', 999, NULL, ?)`)
  .run(new Date(Date.now() - 40 * 86400000).toISOString());

test('reports tokens by reason and per session', async () => {
  const report = await efficiencyReport(db);
  assert.equal(report.sessions, 2);
  assert.equal(report.tokens.chars, 1611);
  assert.equal(report.tokens.total, Math.round(1611 / 3.6));
  assert.equal(report.tokens.byReason.session_start.bytes, 540);
  assert.equal(report.tokens.byReason.session_start.sessions, 2);
  assert.equal(report.tokens.byReason.user_prompt.bytes, 1071);
  assert.equal(report.tokens.perSession, Math.round(Math.round(1611 / 3.6) / 2));
});

test('windows exclude older injections', async () => {
  const week = await efficiencyReport(db, { days: 7 });
  assert.equal(week.tokens.chars, 612);
  assert.equal(week.tokens.byReason.user_prompt.bytes, 72);
  assert.equal(week.windowDays, 7);
  assert.equal(week.outcomes.windowed, true);
});

test('reports recall, dead weight and outcomes', async () => {
  const report = await efficiencyReport(db);
  assert.equal(report.recall.injected, 4);
  assert.equal(report.recall.expanded, 0);
  assert.equal(report.recall.deadWeight, 1);
  assert.equal(report.recall.deadSamples[0].id, short.id);
  assert.equal(report.outcomes.success, 0);
  assert.equal(report.outcomes.windowed, false);
  assert.equal(report.outcomes.tokensPerSuccess, null);
});

test('reports gist coverage and link count', async () => {
  const report = await efficiencyReport(db);
  assert.equal(report.gist.active, 2);
  assert.equal(report.gist.withGist, 1);
  assert.equal(report.gist.coverage, 0.5);
  assert.equal(report.gist.pendingBackfill, 0);
  assert.ok(report.gist.estimatedSavedChars > 0);
  assert.equal(report.links, 1);
});

test('formats a human summary', async () => {
  const text = formatEfficiency(await efficiencyReport(db));
  assert.match(text, /window: all time/);
  assert.match(text, /gist: 1\/2 active/);
  assert.match(text, /links: 1/);
  assert.match(text, /dead weight samples/);
});

test.after(async () => db.close());
