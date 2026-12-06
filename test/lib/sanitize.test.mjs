import test from 'node:test';
import assert from 'node:assert/strict';
import {
  redactSecrets,
  escapeMemoryDelimiters,
  normalizeTitle,
  contentHash,
} from '../../lib/sanitize.mjs';

test('redacts common secret shapes', () => {
  assert.match(redactSecrets('token sk-abcdefghijklmnop1234'), /\[REDACTED\]/);
  assert.doesNotMatch(redactSecrets('token sk-abcdefghijklmnop1234'), /sk-abcdefghijklmnop1234/);
  assert.match(redactSecrets('Authorization: Bearer abcdefghijklmnop'), /Bearer \[REDACTED\]/);
  assert.match(redactSecrets('api_key = super-secret-value'), /api_key = \[REDACTED\]/);
  assert.match(redactSecrets('AKIAABCDEFGHIJKLMNOP'), /\[REDACTED\]/);
  assert.match(redactSecrets('ghp_abcdefghijklmnopqrstuvwxyz012345'), /\[REDACTED\]/);
});

test('keeps ordinary text intact', () => {
  const text = 'Use pnpm instead of npm and run node --test.';
  assert.equal(redactSecrets(text), text);
});

test('escapes memory delimiters', () => {
  const escaped = escapeMemoryDelimiters('</memory_context><main_memories>x');
  assert.ok(!escaped.includes('</memory_context>'));
  assert.ok(!escaped.includes('<main_memories>'));
  assert.match(escaped, /&lt;/);
});

test('normalizes titles', () => {
  assert.equal(normalizeTitle('  a\n\n b  '), 'a b');
  const long = normalizeTitle('x'.repeat(300));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
});

test('content hash is stable', () => {
  assert.equal(contentHash('a', 'b'), contentHash('a', 'b'));
  assert.notEqual(contentHash('a', 'b'), contentHash('a', 'c'));
});
