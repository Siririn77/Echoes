import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCandidates } from '../../lib/extract.mjs';

test('extracts Russian procedure and constraint statements', () => {
  const candidates = extractCandidates('Запомни: используй pnpm вместо npm. Никогда не используй yarn.');
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].kind, 'procedure');
  assert.equal(candidates[1].kind, 'constraint');
});

test('extracts English facts and preferences', () => {
  const candidates = extractCandidates('Please remember that we use Redis db 2. I always prefer pnpm.');
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].kind, 'fact');
  assert.equal(candidates[1].kind, 'preference');
});

test('extracts Chinese facts and constraints', () => {
  const candidates = extractCandidates('记住，我们使用 PostgreSQL。永远不要用 MySQL。');
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].kind, 'fact');
  assert.equal(candidates[1].kind, 'constraint');
});

test('ignores questions and ordinary chatter', () => {
  assert.equal(extractCandidates('What do you remember?').length, 0);
  assert.equal(extractCandidates('Run the tests and fix the failure.').length, 0);
});

test('respects the per-turn cap', () => {
  const candidates = extractCandidates(
    'Remember that we use pnpm. I always prefer dark mode. We decided to use Redis.',
    { max: 2 },
  );
  assert.equal(candidates.length, 2);
});
