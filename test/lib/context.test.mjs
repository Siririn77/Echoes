import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLayeredContext } from '../../lib/context.mjs';

function hit(id, title, body, gist = '') {
  return { memory: { id, title, body, gist } };
}

test('empty input gives an empty block, not undefined', () => {
  const built = buildLayeredContext({ results: [] });
  assert.deepEqual(built, { text: '', ids: [], layers: { summaries: 0, details: 0 } });
});

test('summaries come first and the whole set fits the budget', () => {
  const results = [
    hit('M:1', 'Deploy', 'Deploy runs through Docker Compose on the staging host.'),
    hit('M:2', 'Backups', 'Backups are taken nightly to the object store.'),
    hit('M:3', 'Rollback', 'Rollback takes fifteen minutes from the console.'),
  ];

  const built = buildLayeredContext({ results, budgetChars: 400, detailCount: 0 });

  assert.equal(built.layers.summaries, 3);
  assert.equal(built.layers.details, 0);
  assert.ok(built.text.length <= 400);
  assert.deepEqual(built.ids, ['M:1', 'M:2', 'M:3']);
});

test('a tight budget drops whole lines instead of cutting them mid-word', () => {
  const results = Array.from({ length: 10 }, (_, index) => hit(`M:${index}`, `Note ${index}`, 'x'.repeat(200)));

  const built = buildLayeredContext({ results, budgetChars: 300, detailCount: 0 });

  assert.ok(built.text.length <= 300);
  assert.ok(built.ids.length < results.length, 'not everything can fit, and that is stated by the id list');
  for (const line of built.text.split('\n')) {
    assert.ok(line.startsWith('M:'), 'every line is a whole record line');
  }
});

test('details attach to the top hits only and respect the remaining budget', () => {
  const results = [
    hit('M:1', 'Deploy', 'y'.repeat(500)),
    hit('M:2', 'Backups', 'z'.repeat(500)),
    hit('M:3', 'Rollback', 'q'.repeat(500)),
  ];

  const built = buildLayeredContext({ results, budgetChars: 600, detailCount: 1 });

  assert.equal(built.layers.details, 1);
  assert.ok(built.text.length <= 620, 'detail text must stay inside the budget it was given');
  const detailLines = built.text.split('\n').filter((line) => line.startsWith('  '));
  assert.equal(detailLines.length, 1);
  assert.ok(detailLines[0].includes('M:1'));
});

test('a custom label keeps the caller format', () => {
  const built = buildLayeredContext({
    results: [hit('M:1', 'Deploy', 'Deploy runs through Docker.')],
    labelOf: ({ memory }) => `${memory.id} — ${memory.title} · project`,
    detailCount: 0,
  });
  assert.ok(built.text.startsWith('M:1 — Deploy · project'));
});
