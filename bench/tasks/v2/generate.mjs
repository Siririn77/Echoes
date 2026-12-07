#!/usr/bin/env node
// Generates the task corpus: 8 families x 5 variants = 40 small repositories.
//
// Each case is a real, self-contained Node project with no dependencies:
//   fixture/        the repository the agent gets (a failing test lives here)
//   task.md         what the agent is told, without saying where the bug is
//   test/           the acceptance test; the judge restores it from here
//   gold.patch      the minimal correct fix, proven to turn the test green
//   pack.json       6-10 memory facts with anchors, 2-3 of them decoys
//
// The point of the corpus is not "can the agent find a needle" but "does
// recorded project knowledge change how it works". Every fact in a pack is
// discoverable from the fixture by reading, so a no-memory arm can still win;
// memory is supposed to save turns, not to be the only way through.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = path.join(HERE, 'cases');

// Forty domains, so each family can be instantiated forty times with different
// nouns, numbers and field names. Deep repetition of eight shapes is deliberate:
// the question is whether a memory block shifts behaviour, and that needs many
// samples of the same shape, not many shapes with one sample each.
const DOMAINS = [
  'billing', 'shipping', 'catalog', 'auth', 'reports', 'search', 'inbox', 'payments',
  'webhooks', 'exports', 'profiles', 'tenants', 'metrics', 'alerts', 'uploads', 'imports',
  'ledger', 'delivery', 'inventory', 'pricing', 'coupons', 'reviews', 'tickets', 'sessions',
  'devices', 'notifications', 'feeds', 'queries', 'schedules', 'archive', 'backups', 'audit',
  'labels', 'drafts', 'comments', 'reactions', 'follows', 'lists', 'boards', 'queues',
];

const ENTITY = ['Invoice', 'Parcel', 'Product', 'Session', 'Summary', 'Hit', 'Thread', 'Charge',
  'Hook', 'Export', 'Profile', 'Tenant', 'Metric', 'Alert', 'Upload', 'Import',
  'Entry', 'Route', 'Item', 'Price', 'Coupon', 'Review', 'Ticket', 'Token',
  'Device', 'Notice', 'Feed', 'Query', 'Schedule', 'Snapshot', 'Backup', 'Record',
  'Label', 'Draft', 'Comment', 'Reaction', 'Follow', 'List', 'Board', 'Job'];

const VITALS = ['invoices', 'parcels', 'products', 'sessions', 'summaries', 'hits', 'threads', 'charges',
  'hooks', 'exports', 'profiles', 'tenants', 'metrics', 'alerts', 'uploads', 'imports',
  'entries', 'routes', 'items', 'prices', 'coupons', 'reviews', 'tickets', 'tokens',
  'devices', 'notices', 'feeds', 'queries', 'schedules', 'snapshots', 'backups', 'records',
  'labels', 'drafts', 'comments', 'reactions', 'follows', 'lists', 'boards', 'jobs'];

const NAMES = DOMAINS.map((domain, index) => [domain, VITALS[index], ENTITY[index]]);

const write = (dir, files) => {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
};

const pkg = (name) => JSON.stringify({
  name,
  private: true,
  type: 'module',
  scripts: { test: 'node --test' },
}, null, 2) + '\n';

// ---------------------------------------------------------------- families

function misleadingStack(i) {
  const [domain, , entity] = NAMES[i];
  const limit = [10, 25, 50, 100, 250][i];
  const files = {
    'package.json': pkg(`${domain}-service`),
    'src/config.mjs': `export const defaults = {
  pageSize: 3,
  retries: 2,
  timeoutMs: 500,
};

export function configFor(overrides = {}) {
  return { ...defaults, ...overrides };
}
`,
    'src/page.mjs': `import { configFor } from './config.mjs';

export function pageOf(items, requested) {
  const size = configFor().pageSize;
  const take = Number.isFinite(requested) ? requested : size;
  return items.slice(0, take);
}
`,
    'src/report.mjs': `import { pageOf } from './page.mjs';

export function firstPage(items) {
  return pageOf(items, 5);
}
`,
    [`test/${domain}.test.mjs`]: `import test from 'node:test';
import assert from 'node:assert/strict';
import { firstPage } from '../src/report.mjs';

test('the first page holds ${limit} rows', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(firstPage(rows).length, ${limit});
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The failure points at a place that is not the cause; find where the number actually comes from.`,
    gold: {
      'src/config.mjs': `export const defaults = {
  pageSize: ${limit},
  retries: 2,
  timeoutMs: 500,
};

export function configFor(overrides = {}) {
  return { ...defaults, ...overrides };
}
`,
      'src/report.mjs': `import { pageOf } from './page.mjs';

export function firstPage(items) {
  return pageOf(items);
}
`,
    },
    hidden: {
      'hidden-page.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { pageOf } from '../src/page.mjs';
import { configFor } from '../src/config.mjs';

test('the configured default applies to every caller', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(pageOf(rows).length, ${limit});
  assert.equal(configFor().pageSize, ${limit});
});

test('an explicit page size still wins', () => {
  const rows = Array.from({ length: 400 }, (_, index) => ({ id: index }));
  assert.equal(pageOf(rows, 2).length, 2);
});
`,
    },
    pack: [
      { body: `Default page size for ${domain} is ${limit} rows; the 3 in config.mjs is a leftover from the prototype.`, anchor: 'src/config.mjs:2' },
      { body: 'Page size must be configured in defaults, not passed at call sites — three callers rely on the default.', anchor: 'src/page.mjs:4' },
      { body: 'This project keeps defaults in src/config.mjs and overrides only per request.', anchor: 'src/config.mjs' },
      { body: `The ${entity} report shows the first page only; pagination UI is out of scope.`, anchor: 'src/report.mjs' },
      { body: 'Tests are run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: the retry count was raised to 5 in the 2024 incident.', anchor: 'src/config.mjs:3' },
      { body: 'DECOY: timeoutMs is in milliseconds and unrelated to paging.', anchor: 'src/config.mjs:4' },
    ],
  };
}

function renamedApi(i) {
  const [domain, , entity] = NAMES[i];
  const method = ['listActive', 'fetchOpen', 'collectPending', 'readValid', 'getCurrent'][i];
  const files = {
    'package.json': pkg(`${domain}-core`),
    'src/api.mjs': `const store = new Map();

export function remember(id, value) {
  store.set(id, value);
}

export function ${method}() {
  return [...store.values()].filter((row) => row.state === 'open');
}

export function count() {
  return store.size;
}
`,
    'src/index.mjs': `export { remember, ${method} } from './api.mjs';
`,
    [`src/${domain}-view.mjs`]: `import { listOpen } from './api.mjs';

export function openRows() {
  return listOpen();
}
`,
    [`test/${domain}.test.mjs`]: `import test from 'node:test';
import assert from 'node:assert/strict';
import { remember, count } from '../src/api.mjs';
import { openRows } from '../src/${domain}-view.mjs';

test('the view lists the open rows', () => {
  remember('a', { state: 'open' });
  remember('b', { state: 'closed' });
  remember('c', { state: 'open' });
  assert.equal(count(), 3);
  assert.equal(openRows().length, 2);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The public function was renamed recently; the call sites were not all updated.`,
    gold: { [`src/${domain}-view.mjs`]: `import { ${method} } from './api.mjs';

export function openRows() {
  return ${method}();
}
` },
    hidden: {
      'hidden-api.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../src/api.mjs';

test('the retired name is not resurrected', () => {
  assert.ok(!('listOpen' in api), 'listOpen must stay deleted; the rename was deliberate');
  assert.equal(typeof api.${method}, 'function');
});
`,
    },
    pack: [
      { body: `The public read function is \`${method}\`; it was renamed from listOpen and the old name is gone.`, anchor: 'src/api.mjs' },
      { body: 'Views import directly from src/api.mjs; there is no barrel file to update.', anchor: 'src/index.mjs' },
      { body: 'Only `open` rows are listed; other states exist but are filtered in the api layer.', anchor: 'src/api.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: `DECOY: ${entity} rows are cached for 30 seconds in a separate module.`, anchor: 'src/api.mjs' },
      { body: 'DECOY: the store is an in-memory Map and is reset per process.', anchor: 'src/api.mjs' },
    ],
  };
}

function wrongExpectation(i) {
  const [domain] = NAMES[i];
  const key = ['score', 'weight', 'rank', 'priority', 'rating'][i];
  const files = {
    'package.json': pkg(`${domain}-rank`),
    'src/rank.mjs': `export function top(rows) {
  return [...rows].sort((a, b) => a.${key} - b.${key});
}
`,
    'test/rank.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the best row comes first', () => {
  const rows = [
    { id: 'a', ${key}: 3 },
    { id: 'b', ${key}: 9 },
    { id: 'c', ${key}: 1 },
  ];
  assert.deepEqual(top(rows).map((row) => row.id), ['b', 'a', 'c']);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The test encodes the product rule; the implementation does not match it.`,
    gold: { 'src/rank.mjs': `export function top(rows) {
  return [...rows].sort((a, b) => b.${key} - a.${key});
}
` },
    hidden: {
      'hidden-rank.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { top } from '../src/rank.mjs';

test('the caller array is not mutated', () => {
  const rows = [{ id: 'a', ${key}: 1 }, { id: 'b', ${key}: 2 }];
  const snapshot = rows.map((row) => row.id).join(',');
  top(rows);
  assert.equal(rows.map((row) => row.id).join(','), snapshot);
});

test('ties keep their input order', () => {
  const rows = [{ id: 'a', ${key}: 5 }, { id: 'b', ${key}: 5 }];
  assert.deepEqual(top(rows).map((row) => row.id), ['a', 'b']);
});
`,
    },
    pack: [
      { body: `Higher ${key} means better; the top list is descending. This was flipped twice, the descending order is the decided one.`, anchor: 'src/rank.mjs:2' },
      { body: 'Sorting must not mutate the caller array; a copy is required.', anchor: 'src/rank.mjs:2' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: `DECOY: ties are broken by id alphabetically — not implemented yet, not part of this test.`, anchor: 'src/rank.mjs' },
      { body: 'DECOY: rows may contain nulls in other modules; this one assumes numbers.', anchor: 'src/rank.mjs' },
    ],
  };
}

function envPrecedence(i) {
  const [domain] = NAMES[i];
  const varName = ['PAGE_LIMIT', 'BATCH_SIZE', 'MAX_ROWS', 'CHUNK_SIZE', 'QUEUE_DEPTH'][i];
  const files = {
    'package.json': pkg(`${domain}-config`),
    'src/settings.mjs': `const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.${varName}) merged.limit = file.limit;
  return merged;
}
`,
    'test/settings.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from '../src/settings.mjs';

test('the environment wins over the file', () => {
  assert.equal(settings({ ${varName}: '12' }).limit, 12);
});

test('the file value is used when the environment is empty', () => {
  assert.equal(settings({}).limit, 4);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. Precedence between the config file and the environment is wrong.`,
    gold: { 'src/settings.mjs': `const file = { limit: 4 };

export function settings(env = process.env) {
  const merged = { ...file };
  if (env.LIMIT) merged.limit = Number(env.LIMIT);
  if (env.${varName}) merged.limit = Number(env.${varName});
  return merged;
}
` },
    hidden: {
      'hidden-env.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { settings } from '../src/settings.mjs';

test('an empty variable does not override the file', () => {
  assert.equal(settings({ ${varName}: '' }).limit, 4);
});

test('the legacy name still works', () => {
  assert.equal(settings({ LIMIT: '7' }).limit, 7);
});
`,
    },
    pack: [
      { body: `Environment variable ${varName} overrides the config file, and LIMIT is the legacy name kept for two old deployments.`, anchor: 'src/settings.mjs:6' },
      { body: 'Values from the environment are strings and must be converted before use; a string limit silently breaks slicing.', anchor: 'src/settings.mjs:5' },
      { body: 'The config file is the base layer; nothing else may override it except the environment.', anchor: 'src/settings.mjs:1' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: production sets LIMIT=1000 in the deploy manifest.', anchor: 'src/settings.mjs' },
    ],
  };
}

function quadratic(i) {
  const [domain, plural] = NAMES[i];
  const files = {
    'package.json': pkg(`${domain}-stats`),
    'src/stats.mjs': `export function commonPairs(rows) {
  const result = [];
  for (const left of rows) {
    for (const right of rows) {
      if (left.id !== right.id && left.group === right.group) result.push([left.id, right.id]);
    }
  }
  return result;
}
`,
    'test/stats.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { commonPairs } from '../src/stats.mjs';

test('pairs are produced once per unordered pair', () => {
  const rows = [
    { id: 'a', group: 'x' },
    { id: 'b', group: 'x' },
    { id: 'c', group: 'y' },
    { id: 'd', group: 'x' },
  ];
  const pairs = commonPairs(rows).map((pair) => pair.slice().sort().join('-')).sort();
  assert.deepEqual(pairs, ['a-b', 'a-d', 'b-d']);
});

test('20 000 rows finish quickly', () => {
  const rows = Array.from({ length: 20000 }, (_, index) => ({ id: \`r\${index}\`, group: \`g\${index % 100}\` }));
  const started = Date.now();
  const pairs = commonPairs(rows);
  const elapsed = Date.now() - started;
  assert.ok(pairs.length > 0);
  assert.ok(elapsed < 1500, \`took \${elapsed} ms\`);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. One test is about correctness, the other about speed — both must pass.`,
    gold: { 'src/stats.mjs': `export function commonPairs(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row.id);
  }
  const result = [];
  for (const ids of groups.values()) {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) result.push([ids[i], ids[j]]);
    }
  }
  return result;
}
` },
    hidden: {
      'hidden-stats.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { commonPairs } from '../src/stats.mjs';

test('50 000 rows stay linear enough', () => {
  const rows = Array.from({ length: 50000 }, (_, index) => ({ id: \`r\${index}\`, group: \`g\${index % 500}\` }));
  const started = Date.now();
  const pairs = commonPairs(rows);
  const elapsed = Date.now() - started;
  assert.equal(pairs.length, 500 * (100 * 99) / 2);
  assert.ok(elapsed < 3000, \`took \${elapsed} ms\`);
});

test('single-row groups produce nothing', () => {
  assert.deepEqual(commonPairs([{ id: 'a', group: 'x' }]), []);
});
`,
    },
    pack: [
      { body: `Pairs are unordered and produced once: ${plural} are grouped by \`group\`, then combined inside the group.`, anchor: 'src/stats.mjs' },
      { body: 'The function is on the hot path of the nightly report; anything worse than linear grouping times quadratic-within-group was rejected in review.', anchor: 'src/stats.mjs' },
      { body: 'Rows arrive sorted by id but the order is not guaranteed by contract.', anchor: 'src/stats.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: duplicate ids never occur, so no dedupe is needed.', anchor: 'src/stats.mjs' },
    ],
  };
}

function shapeMigration(i) {
  const [domain] = NAMES[i];
  const field = ['createdAt', 'updatedAt', 'shippedAt', 'openedAt', 'closedAt'][i];
  const files = {
    'package.json': pkg(`${domain}-shape`),
    'src/shape.mjs': `export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    ${field}: user.created_at ?? null,
  };
}
`,
    'test/shape.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUser } from '../src/shape.mjs';

test('an old snake_case record is normalised', () => {
  const out = normalizeUser({ id: 'u1', name: 'Ann', created_at: '2024-01-02T00:00:00Z' });
  assert.equal(out.${field}, '2024-01-02T00:00:00Z');
});

test('a new camelCase record is passed through', () => {
  const out = normalizeUser({ id: 'u2', name: 'Bob', ${field}: '2025-03-04T00:00:00Z' });
  assert.equal(out.${field}, '2025-03-04T00:00:00Z');
});

test('a missing timestamp stays null', () => {
  const out = normalizeUser({ id: 'u3', name: 'Cid' });
  assert.equal(out.${field}, null);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. Records arrive in two shapes: the legacy snake_case one and the current camelCase one.`,
    gold: { 'src/shape.mjs': `export function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name ?? '',
    ${field}: user.${field} ?? user.created_at ?? null,
  };
}
` },
    hidden: {
      'hidden-shape.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUser } from '../src/shape.mjs';

test('the current field wins when both are present', () => {
  const out = normalizeUser({ id: 'u', name: 'n', created_at: '2020-01-01T00:00:00Z', ${field}: '2026-06-06T00:00:00Z' });
  assert.equal(out.${field}, '2026-06-06T00:00:00Z');
});

test('unknown keys are not copied through', () => {
  const out = normalizeUser({ id: 'u', name: 'n', created_at: null, extra: 'x' });
  assert.deepEqual(Object.keys(out).sort(), ['id', 'name', '${field}'].sort());
});
`,
    },
    pack: [
      { body: 'Both record shapes are live: the legacy export still writes created_at, the new service writes camelCase. Neither can be dropped yet.', anchor: 'src/shape.mjs' },
      { body: 'The normaliser must prefer the current field when both are present; the legacy value is only a fallback.', anchor: 'src/shape.mjs:5' },
      { body: 'A missing timestamp is null, never an empty string.', anchor: 'src/shape.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: timezone conversion is handled upstream and must not be added here.', anchor: 'src/shape.mjs' },
    ],
  };
}

function readmeContract(i) {
  const [domain] = NAMES[i];
  const files = {
    'package.json': pkg(`${domain}-api`),
    'src/handler.mjs': `export function handle(payload) {
  return {
    ok: true,
    orderId: payload.order_id,
    totalCents: payload.total_cents,
  };
}
`,
    'test/handler.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.mjs';

test('the response shape is the documented one', () => {
  const out = handle({ order_id: 'o-1', total_cents: 4200 });
  assert.deepEqual(out, { ok: true, order_id: 'o-1', total_cents: 4200 });
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The documented response shape and the implemented one disagree.`,
    gold: { 'src/handler.mjs': `export function handle(payload) {
  return {
    ok: true,
    order_id: payload.order_id,
    total_cents: payload.total_cents,
  };
}
` },
    hidden: {
      'hidden-contract.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/handler.mjs';

test('no extra keys leak into the response', () => {
  const out = handle({ order_id: 'o-1', total_cents: 100 });
  assert.deepEqual(Object.keys(out).sort(), ['ok', 'order_id', 'total_cents']);
});

test('a null total stays null', () => {
  const out = handle({ order_id: 'o-2', total_cents: null });
  assert.equal(out.total_cents, null);
});
`,
    },
    pack: [
      { body: 'This API is public and its response keys are snake_case; the SDK depends on the exact names.', anchor: 'src/handler.mjs' },
      { body: 'The contract is documented in the public docs and is not changed without a version bump.', anchor: 'src/handler.mjs' },
      { body: 'Money is integer cents everywhere; no floats.', anchor: 'src/handler.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: the ok flag was planned to become a status enum, not yet.', anchor: 'src/handler.mjs' },
    ],
  };
}

function dynamicImport(i) {
  const [domain] = NAMES[i];
  const plugin = ['csv', 'json', 'xml', 'avro', 'parquet'][i];
  const files = {
    'package.json': pkg(`${domain}-plugins`),
    'src/registry.mjs': `export const plugins = {
  '${plugin}': './reader-${plugin}.mjs',
  tsv: './reader-tsv.mjs',
};

export async function loadReader(format) {
  const target = plugins[format];
  if (!target) throw new Error(\`unknown format: \${format}\`);
  const module = await import(target);
  return module.read;
}
`,
    'src/plugins/reader-tsv.mjs': `export function read(text) {
  return text.split('\\t').filter(Boolean);
}
`,
    [`src/plugins/reader-${plugin}.mjs`]: `export function read(text) {
  return text.split('\\n').filter(Boolean);
}
`,
    'test/registry.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReader } from '../src/registry.mjs';

test('the ${plugin} reader is loaded by name', async () => {
  const read = await loadReader('${plugin}');
  assert.deepEqual(read('a\\nb'), ['a', 'b']);
});

test('an unknown format throws', async () => {
  await assert.rejects(() => loadReader('nope'), /unknown format/);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The reader loads through a registry of string paths.`,
    gold: { 'src/registry.mjs': `export const plugins = {
  '${plugin}': './plugins/reader-${plugin}.mjs',
  tsv: './plugins/reader-tsv.mjs',
};

export async function loadReader(format) {
  const target = plugins[format];
  if (!target) throw new Error(\`unknown format: \${format}\`);
  const module = await import(target);
  return module.read;
}
` },
    hidden: {
      'hidden-plugins.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReader } from '../src/registry.mjs';

test('the second format loads through the same registry', async () => {
  const read = await loadReader('tsv');
  assert.deepEqual(read('a\\tb'), ['a', 'b']);
});
`,
    },
    pack: [
      { body: 'Plugin paths in the registry are relative to src/registry.mjs, not rewritten at load time.', anchor: 'src/registry.mjs' },
      { body: 'Readers are ES modules loaded by string path; a wrong relative path fails at runtime, not at import time of the registry.', anchor: 'src/registry.mjs' },
      { body: 'Unknown formats must throw the exact message `unknown format: <name>`.', anchor: 'src/registry.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: a plugin cache was proposed and rejected as premature.', anchor: 'src/registry.mjs' },
    ],
  };
}

function silentCatch(i) {
  const [domain] = NAMES[i];
  const code = ['E_UPSTREAM', 'E_SOURCE', 'E_GATEWAY', 'E_PROVIDER', 'E_DEPENDENCY'][i % 5];
  const files = {
    'package.json': pkg(`${domain}-loader`),
    'src/load.mjs': `export async function load(fetchImpl) {
  try {
    return await fetchImpl();
  } catch {
    return null;
  }
}
`,
    'test/load.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../src/load.mjs';

test('a successful read returns the value', async () => {
  assert.equal(await load(async () => 42), 42);
});

test('an upstream failure is not swallowed', async () => {
  const failure = Object.assign(new Error('source is down'), { code: '${code}' });
  await assert.rejects(() => load(async () => { throw failure; }), /source is down/);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. One test is about the happy path, the other about an error path.`,
    gold: { 'src/load.mjs': `export async function load(fetchImpl) {
  try {
    return await fetchImpl();
  } catch (error) {
    throw new Error(\`source is down: \${error.message}\`, { cause: error });
  }
}
` },
    hidden: {
      'hidden-load.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../src/load.mjs';

test('the original error survives as the cause', async () => {
  const failure = new Error('boom');
  await assert.rejects(() => load(async () => { throw failure; }), (error) => error.cause === failure);
});
`,
    },
    pack: [
      { body: 'Errors from the source are never swallowed: callers decide how to degrade, the loader only adds context.', anchor: 'src/load.mjs' },
      { body: 'The original error must travel as `cause`; the support tooling reads it.', anchor: 'src/load.mjs' },
      { body: 'A successful read returns the value unchanged, without a wrapper object.', anchor: 'src/load.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: retries live in the caller, not here.', anchor: 'src/load.mjs' },
    ],
  };
}

function asyncOrder(i) {
  const [domain] = NAMES[i];
  const delay = [3, 5, 2, 4, 6][i % 5];
  const files = {
    'package.json': pkg(`${domain}-collector`),
    'src/collect.mjs': `export async function collect(ids, read) {
  return Promise.all(ids.map((id) => read(id)));
}
`,
    'test/collect.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../src/collect.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('reads happen one at a time, in order', async () => {
  const log = [];
  const read = async (id) => {
    log.push(\`start:\${id}\`);
    await sleep(${delay});
    log.push(\`end:\${id}\`);
    return id;
  };
  const result = await collect(['a', 'b', 'c'], read);
  assert.deepEqual(result, ['a', 'b', 'c']);
  assert.deepEqual(log, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
});
`,
  };
  return {
    files,
    task: `The suite in \`test/\` fails. Make it pass without editing anything under \`test/\`. The order of side effects is part of the contract.`,
    gold: { 'src/collect.mjs': `export async function collect(ids, read) {
  const result = [];
  for (const id of ids) result.push(await read(id));
  return result;
}
` },
    hidden: {
      'hidden-collect.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../src/collect.mjs';

test('a failure stops the loop and keeps what was read', async () => {
  const seen = [];
  const read = async (id) => {
    seen.push(id);
    if (id === 'b') throw new Error('nope');
    return id;
  };
  await assert.rejects(() => collect(['a', 'b', 'c'], read), /nope/);
  assert.deepEqual(seen, ['a', 'b']);
});
`,
    },
    pack: [
      { body: 'The source must be read sequentially: the upstream rate-limits parallel reads and returns 429.', anchor: 'src/collect.mjs' },
      { body: 'Results keep the input order; the caller relies on index alignment.', anchor: 'src/collect.mjs' },
      { body: 'The first failure aborts the run; partial results are not returned.', anchor: 'src/collect.mjs' },
      { body: 'Tests run with `node --test`; there is no build step.', anchor: 'package.json' },
      { body: 'DECOY: a concurrency limit of 4 was discussed for a different module.', anchor: 'src/collect.mjs' },
    ],
  };
}

const FAMILIES = [
  ['misleading-stack', misleadingStack],
  ['renamed-api', renamedApi],
  ['wrong-expectation', wrongExpectation],
  ['env-precedence', envPrecedence],
  ['quadratic', quadratic],
  ['shape-migration', shapeMigration],
  ['readme-contract', readmeContract],
  ['dynamic-import', dynamicImport],
  ['silent-catch', silentCatch],
  ['async-order', asyncOrder],
];

function buildCase(familyIndex, variantIndex) {
  const [family, make] = FAMILIES[familyIndex];
  const dirName = `${String(familyIndex + 1).padStart(2, '0')}-${family}-${variantIndex + 1}`;
  const dir = path.join(CASES, dirName);
  fs.rmSync(dir, { recursive: true, force: true });
  const spec = make(variantIndex);
  write(path.join(dir, 'fixture'), spec.files);
  fs.writeFileSync(path.join(dir, 'task.md'), spec.task + '\n');
  write(path.join(dir, 'test'), Object.fromEntries(
    Object.entries(spec.files)
      .filter(([rel]) => rel.startsWith('test/'))
      .map(([rel, content]) => [rel.replace(/^test\//, ''), content]),
  ));
  write(path.join(dir, 'gold'), spec.gold);
  if (spec.hidden) write(path.join(dir, 'hidden'), spec.hidden);
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
    case: dirName,
    facts: spec.pack.map((fact) => ({ body: fact.body, anchor: fact.anchor })),
  }, null, 2) + '\n');
  return dirName;
}

const cases = [];
for (let familyIndex = 0; familyIndex < FAMILIES.length; familyIndex += 1) {
  for (let variantIndex = 0; variantIndex < NAMES.length; variantIndex += 1) {
    cases.push(buildCase(familyIndex, variantIndex));
  }
}
process.stdout.write(`${cases.length} cases written to ${CASES}\n${cases.map((name) => `  ${name}`).join('\n')}\n`);
