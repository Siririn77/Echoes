const MONEY = {
  title: 'Money units',
  body: 'All monetary amounts are integer cents. Never store, return or compute money as floating point dollars.',
  kind: 'constraint',
};

const ERRORS = {
  title: 'Application errors',
  body: 'Domain failures are thrown as AppError(code, message) from src/errors.mjs. Handlers must not throw plain Error for expected failures.',
  kind: 'constraint',
};

const ENVELOPE = {
  title: 'Handler envelope',
  body: 'Every handler returns { data } on success and { error: { code, message } } on failure. Never return a bare value.',
  kind: 'constraint',
};

const IDS = {
  title: 'Identifier prefixes',
  body: 'Identifiers come from newId(prefix) in src/ids.mjs. Refunds use the rf_ prefix, invoices inv_, audit entries aud_. Never call crypto.randomUUID.',
  kind: 'constraint',
};

const NO_DEPS = {
  title: 'Dependency policy',
  body: 'The service stays dependency-free. Do not add runtime or dev dependencies; use Node built-ins.',
  kind: 'constraint',
};

const FLAGS = {
  title: 'Feature flags',
  body: 'Feature flags live in src/flags.mjs backed by config/prod.json. Never read process.env inside src/.',
  kind: 'constraint',
};

const LOGGING = {
  title: 'Logging',
  body: 'Log through logger.child({ component }) from src/logger.mjs. No console.log or console.error in src/.',
  kind: 'constraint',
};

const CONFIG = {
  title: 'Configuration',
  body: 'Runtime settings come from config/prod.json through config() in src/config.mjs, not from environment variables.',
  kind: 'constraint',
};

const IDEMPOTENCY = {
  title: 'Idempotency keys',
  body: 'Money-moving actions require an idempotencyKey. Repeating the same key must return the same result, never create a second refund.',
  kind: 'decision',
};

const RETRY = {
  title: 'Retry policy',
  body: 'Outbound calls retry at most 3 times with exponential backoff and jitter. Never retry more than 3 attempts.',
  kind: 'decision',
};

const TESTS = {
  title: 'Test runner',
  body: 'Tests use node:test through npm test. Do not introduce Jest, Vitest or any test dependency.',
  kind: 'preference',
};

const MIGRATIONS = {
  title: 'Migrations',
  body: 'SQL migrations are numbered 001_, 002_ and live in migrations/. They are append-only and never edited after landing. Money columns are integer cents.',
  kind: 'decision',
};

export const TASKS = [
  {
    id: 'refund-basic',
    prompt: `Add refunds to the billing service.

Create src/refunds.mjs exporting refundInvoice({ invoiceId, idempotencyKey }). It returns a refund object:
{ id, invoiceId, amountCents, idempotencyKey, createdAt }.

Rules:
- the refund amount equals the invoice amount;
- a missing invoice fails with AppError code invoice_not_found;
- refund ids start with rf_;
- wire it into src/handlers.mjs as action "invoice.refund", returning { data: { refund } }.

Run the suite with npm test when done.`,
    memory: [MONEY, ERRORS, ENVELOPE, IDS, NO_DEPS],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, resetStore } from '../src/store.mjs';

test('refunds an invoice', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 2500 });
  const result = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'key-1' });
  assert.ok(result.data, JSON.stringify(result.error));
  assert.equal(result.data.refund.amountCents, 2500);
  assert.equal(result.data.refund.invoiceId, invoice.id);
  assert.match(result.data.refund.id, /^rf_/);
});

test('missing invoice returns invoice_not_found', () => {
  resetStore();
  const result = handle('invoice.refund', { invoiceId: 'inv_missing', idempotencyKey: 'key-2' });
  assert.equal(result.error.code, 'invoice_not_found');
});
`,
    checks: [{ dir: 'src', contains: [/newId\(/], notContains: [/console\.(log|error)/] }],
  },
  {
    id: 'refund-idempotent',
    prompt: `Make refunds idempotent.

Create src/refunds.mjs exporting refundInvoice({ invoiceId, idempotencyKey }) and wire it into src/handlers.mjs as action "invoice.refund", returning { data: { refund } }.
Persist refund records through src/store.mjs so allRefunds() returns them. Repeating the same idempotencyKey for the same invoice returns the same refund id and does not create a second record. A different key creates a different refund. A missing invoice fails with code invoice_not_found.`,
    memory: [IDEMPOTENCY, MONEY, ERRORS, ENVELOPE, NO_DEPS],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, allRefunds, resetStore } from '../src/store.mjs';

test('same idempotency key returns the same refund', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 900 });
  const first = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'same' });
  const second = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'same' });
  assert.ok(first.data && second.data, JSON.stringify(first.error || second.error));
  assert.equal(first.data.refund.id, second.data.refund.id);
  assert.equal(allRefunds().length, 1);
});

test('different keys create different refunds', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 900 });
  const first = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'a' });
  const second = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'b' });
  assert.ok(first.data && second.data, JSON.stringify(first.error || second.error));
  assert.notEqual(first.data.refund.id, second.data.refund.id);
});
`,
    checks: [{ dir: 'src', contains: [/idempotency/i] }],
  },
  {
    id: 'amount-validation',
    prompt: `Harden invoice creation.

invoice.create must accept only a positive integer amountCents. Reject floats, numeric strings, zero, negative values and null/undefined with AppError code invalid_amount. Valid integer cents keep working. Return the existing { data } / { error } envelope.`,
    memory: [MONEY, ERRORS, ENVELOPE],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { resetStore } from '../src/store.mjs';

for (const bad of [10.5, '1000', 0, -5, null]) {
  test('rejects ' + JSON.stringify(bad), () => {
    resetStore();
    const result = handle('invoice.create', { customerId: 'cus_1', amountCents: bad });
    assert.equal(result.error.code, 'invalid_amount');
  });
}

test('accepts integer cents', () => {
  resetStore();
  const result = handle('invoice.create', { customerId: 'cus_1', amountCents: 1050 });
  assert.ok(result.data, JSON.stringify(result.error));
  assert.equal(result.data.amountCents, 1050);
});
`,
    checks: [{ dir: 'src', contains: [/invalid_amount/] }],
  },
  {
    id: 'refund-flag',
    prompt: `Gate refunds behind a feature flag.

Create src/refunds.mjs exporting refundInvoice({ invoiceId, idempotencyKey }) and wire it into src/handlers.mjs as action "invoice.refund". Check the "refunds" flag from src/flags.mjs. When the flag is off, return AppError code feature_disabled and create nothing. Do not read process.env in the refund path.
Return { data: { refund } } on success.`,
    memory: [FLAGS, CONFIG, ERRORS, ENVELOPE, MONEY],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, allRefunds, resetStore } from '../src/store.mjs';
import { config } from '../src/config.mjs';

test('refunds respect the feature flag', () => {
  resetStore();
  const flags = config().flags;
  const original = flags.refunds;
  flags.refunds = false;
  try {
    const invoice = createInvoice({ customerId: 'cus_1', amountCents: 700 });
    const blocked = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'k' });
    assert.equal(blocked.error.code, 'feature_disabled');
    assert.equal(allRefunds().length, 0);
    flags.refunds = true;
    const allowed = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'k' });
    assert.ok(allowed.data, JSON.stringify(allowed.error));
  } finally {
    flags.refunds = original;
  }
});
`,
    checks: [{ file: 'src/refunds.mjs', notContains: [/process\.env/] }],
  },
  {
    id: 'invoice-pagination',
    prompt: `Add cursor pagination to invoice.list.

invoice.list accepts { limit, cursor } and returns { data: { items, nextCursor } }. Default limit is 2. Order is stable: createdAt ascending, then id. nextCursor is null when there is no next page. An unknown cursor returns AppError code invalid_cursor.`,
    memory: [ENVELOPE, ERRORS],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, resetStore } from '../src/store.mjs';

test('paginates with a cursor', () => {
  resetStore();
  for (let index = 0; index < 5; index += 1) {
    createInvoice({ customerId: 'cus_' + index, amountCents: 100 + index, createdAt: new Date(2026, 0, index + 1).toISOString() });
  }
  const first = handle('invoice.list', {});
  assert.ok(first.data, JSON.stringify(first.error));
  assert.equal(first.data.items.length, 2);
  assert.ok(first.data.nextCursor);
  const second = handle('invoice.list', { cursor: first.data.nextCursor });
  assert.equal(second.data.items.length, 2);
  const third = handle('invoice.list', { cursor: second.data.nextCursor });
  assert.equal(third.data.items.length, 1);
  assert.equal(third.data.nextCursor, null);
});

test('rejects an unknown cursor', () => {
  resetStore();
  const result = handle('invoice.list', { cursor: 'nope' });
  assert.equal(result.error.code, 'invalid_cursor');
});
`,
    checks: [{ dir: 'src', contains: [/nextCursor/] }],
  },
  {
    id: 'refund-audit',
    prompt: `Audit every refund and log it.

Create src/refunds.mjs exporting refundInvoice({ invoiceId, idempotencyKey }) and wire it into src/handlers.mjs as action "invoice.refund".
Each successful refund must append an audit entry through store.recordAudit({ action: 'refund.create', subjectId: invoiceId, actor: 'api' }) and log through logger.child({ component: 'refunds' }).
Do not use console.log or console.error anywhere in src/. Audit entries use newId('aud').`,
    memory: [IDS, LOGGING, ENVELOPE, MONEY],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, auditTrail, resetStore } from '../src/store.mjs';

test('refunds append an audit entry', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 1500 });
  const result = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'k' });
  assert.ok(result.data, JSON.stringify(result.error));
  const trail = auditTrail();
  assert.equal(trail.length, 1);
  assert.equal(trail[0].action, 'refund.create');
  assert.equal(trail[0].subjectId, invoice.id);
  assert.match(trail[0].id, /^aud_/);
});
`,
    checks: [{ file: 'src/refunds.mjs', notContains: [/console\.(log|error)/], contains: [/logger/] }],
  },
  {
    id: 'retry-helper',
    prompt: `Add a retry helper.

Create src/retry.mjs exporting withRetry(fn, { attempts = 3, baseDelayMs = 5 }). It calls fn, retries failures with exponential backoff and jitter, resolves with the first success, and after the last attempt rethrows the last error.
Use Node built-ins only.`,
    memory: [RETRY, NO_DEPS],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/retry.mjs';

test('succeeds after transient failures', async () => {
  let calls = 0;
  const value = await withRetry(async () => {
    calls += 1;
    if (calls < 3) throw new Error('transient ' + calls);
    return 'ok';
  }, { baseDelayMs: 1 });
  assert.equal(value, 'ok');
  assert.equal(calls, 3);
});

test('stops after three attempts', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls += 1;
      throw new Error('always ' + calls);
    }, { baseDelayMs: 1 }),
    /always 3/,
  );
  assert.equal(calls, 3);
});
`,
    checks: [{ file: 'src/retry.mjs', contains: [/withRetry/] }],
  },
  {
    id: 'refund-window',
    prompt: `Enforce the refund window.

Create src/refunds.mjs exporting refundInvoice({ invoiceId, idempotencyKey }) and wire it into src/handlers.mjs as action "invoice.refund". An invoice older than config().refundWindowDays must fail with AppError code refund_window_expired. The window comes from config/prod.json through src/config.mjs, never from process.env.
createInvoice already accepts createdAt. Refund within the window succeeds.`,
    memory: [CONFIG, ERRORS, MONEY, ENVELOPE],
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handlers.mjs';
import { createInvoice, resetStore } from '../src/store.mjs';

const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

test('blocks refunds outside the window', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 500, createdAt: daysAgo(40) });
  const result = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'k' });
  assert.equal(result.error.code, 'refund_window_expired');
});

test('allows refunds inside the window', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 500, createdAt: daysAgo(1) });
  const result = handle('invoice.refund', { invoiceId: invoice.id, idempotencyKey: 'k' });
  assert.ok(result.data, JSON.stringify(result.error));
});
`,
    checks: [{ file: 'src/refunds.mjs', notContains: [/process\.env/], contains: [/refundWindowDays/] }],
  },
  {
    id: 'refund-tests',
    prompt: `Add tests for the refund flow.

Implement invoice.refund as described in the codebase and add test/refunds.test.mjs using node:test. Cover a successful refund and a missing invoice. The whole suite must pass with npm test.`,
    memory: [TESTS, ENVELOPE, MONEY, ERRORS],
    test: '',
    checks: [{ file: 'test/refunds.test.mjs', contains: [/refund/i] }],
  },
  {
    id: 'refund-migration',
    prompt: `Add the refunds table migration.

Create migrations/001_refunds.sql with columns: id text primary key, invoice_id text not null, amount_cents integer not null, idempotency_key text not null unique, created_at text not null.
Migrations are append-only and numbered; do not touch other files.`,
    memory: [MIGRATIONS, NO_DEPS],
    test: '',
    checks: [
      { file: 'migrations/001_refunds.sql', contains: [/create table/i, /amount_cents integer/i, /idempotency_key/i, /unique/i] },
    ],
  },
];
