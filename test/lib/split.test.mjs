import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, filterSplit, guardOutputPath } from '../../bench/split.mjs';

const rows = Array.from({ length: 300 }, (_, index) => ({ question_id: `q${index}` }));

test('the split is deterministic and disjoint', () => {
  const dev = filterSplit(rows, { split: 'dev' });
  const holdout = filterSplit(rows, { split: 'holdout' });

  assert.deepEqual(filterSplit(rows, { split: 'dev' }), dev, 'a second call must give the same rows');
  assert.equal(dev.length + holdout.length, rows.length);

  const devIds = new Set(dev.map((row) => row.question_id));
  assert.ok(holdout.every((row) => !devIds.has(row.question_id)), 'no question may sit in both halves');
});

test('the ratio lands near its target without being exact', () => {
  const dev = filterSplit(rows, { split: 'dev' });
  const share = dev.length / rows.length;
  assert.ok(share > 0.6 && share < 0.8, `expected roughly 70%, got ${(share * 100).toFixed(1)}%`);
});

test('all returns everything untouched', () => {
  assert.equal(filterSplit(rows, { split: 'all' }).length, rows.length);
});

test('an unknown split is an error, not a silent empty set', () => {
  assert.throws(() => filterSplit(rows, { split: 'train' }), /unknown split/);
});

test('results may only be written to a file that names its split', () => {
  assert.throws(() => guardOutputPath('bench/lme-dev-500.json', 'holdout'), /contains "holdout"/);
  assert.throws(() => guardOutputPath('bench/lme-holdout-157.json', 'dev'), /contains "dev"/);
  assert.equal(guardOutputPath('bench/lme-holdout-157.json', 'holdout'), 'bench/lme-holdout-157.json');
  assert.equal(guardOutputPath('bench/anything.json', 'all'), 'bench/anything.json');
});

test('bucketOf is stable for a given id across calls', () => {
  assert.equal(bucketOf('q42'), bucketOf('q42'));
});
