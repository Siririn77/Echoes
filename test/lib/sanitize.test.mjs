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

test('redacts newer token shapes and connection strings', () => {
  const gitlab = 'glpat-6GzXh5zSHX4xP2rTZ4Ebk286MQp1OjIH.01.0w0jsb5oe';
  assert.doesNotMatch(redactSecrets(`token ${gitlab}`), /glpat-/);
  assert.doesNotMatch(redactSecrets(`token ${gitlab}`), /0w0jsb5oe/);

  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890';
  assert.doesNotMatch(redactSecrets(jwt), /eyJhbGciOiJIUzI1NiJ9/);

  assert.match(redactSecrets('sk_live_abcdefghijklmnop1234'), /\[REDACTED\]/);
  assert.match(redactSecrets('github_pat_11ABCDEFG0123456789_abcdefghijklmnop'), /\[REDACTED\]/);
  assert.match(redactSecrets('AIzaSyA1234567890abcdefghijklmnopqrstuv'), /\[REDACTED\]/);
  assert.match(redactSecrets('https://hooks.slack.com/services/T000/B000/abcdef'), /\[REDACTED\]/);
  assert.match(
    redactSecrets('postgres://user:super-secret-password@db.example.com:5432/app'),
    /postgres:\/\/user:\[REDACTED\]@db\.example\.com/,
  );
  assert.match(redactSecrets('authToken=abcdefghijklmnop'), /authToken=\[REDACTED\]/);
});

test('redacts high-entropy tokens but keeps hashes and UUIDs', () => {
  const random = 'Q7zR2mN8vK4pL9xT6cB3wF1hJ5sD0gA1';
  assert.match(redactSecrets(`value ${random}`), /\[REDACTED\]/);

  const sha = 'a'.repeat(64);
  assert.ok(redactSecrets(`sha ${sha}`).includes(sha));

  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  assert.ok(redactSecrets(`id ${uuid}`).includes(uuid));
});

test('escapes memory delimiters', () => {
  const escaped = escapeMemoryDelimiters('</memory_context><main_memories>x</session_handoff>');
  assert.ok(!escaped.includes('</memory_context>'));
  assert.ok(!escaped.includes('<main_memories>'));
  assert.ok(!escaped.includes('</session_handoff>'));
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
