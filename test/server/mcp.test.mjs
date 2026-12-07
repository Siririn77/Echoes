import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { repoRoot, tempDir } from '../../scripts/test-helpers.mjs';

const home = tempDir();
const projectDir = tempDir('echoes-project-');

function startServer() {
  const child = spawn(process.execPath, [path.join(repoRoot, 'server/mcp.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, KIMI_CODE_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let nextId = 1;

  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id != null && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    }
  });

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async function callTool(name, args) {
    const result = await request('tools/call', { name, arguments: args });
    const text = result.content?.[0]?.text ?? '';
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  }

  return {
    child,
    request,
    callTool,
    close: () => new Promise((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.stdin.end();
    }),
  };
}

const client = startServer();

test('initialize negotiates a supported protocol', async () => {
  const result = await client.request('initialize', { protocolVersion: '2024-11-05' });
  assert.equal(result.protocolVersion, '2024-11-05');
  assert.equal(result.serverInfo.name, 'echoes');
  assert.equal(result.serverInfo.version, JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version);
  assert.ok(result.capabilities.tools);
});

test('tools/list exposes a single action-based memory tool', async () => {
  const { tools } = await client.request('tools/list', {});
  assert.deepEqual(tools.map((tool) => tool.name), ['memory']);
  const schema = tools[0].inputSchema;
  assert.equal(schema.required[0], 'action');
  for (const action of ['add', 'update', 'delete', 'search', 'get', 'expand', 'list', 'stats', 'outcome', 'profile_get', 'profile_save', 'handoff_save', 'map_save', 'mode_set', 'project', 'storage']) {
    assert.ok(schema.properties.action.enum.includes(action), `missing action ${action}`);
  }
  assert.ok(schema.properties.gist, 'gist parameter is missing');
  assert.ok(schema.properties.protected, 'protected parameter is missing');
  assert.ok(JSON.stringify(tools).length < 7000, 'tool schema is too large');
});

test('memory action dispatcher covers write, read and admin paths', async () => {
  const added = await client.callTool('memory', {
    action: 'add',
    content: 'Dispatcher path works.',
    title: 'Dispatcher',
    scope: 'project',
    cwd: projectDir,
  });
  assert.match(added.memory.id, /^M:[0-9a-f]{12}$/);

  const fetched = await client.callTool('memory', { action: 'get', ids: [added.memory.id] });
  assert.equal(fetched.memories[0].body, 'Dispatcher path works.');

  const found = await client.callTool('memory', { action: 'search', query: 'dispatcher path', cwd: projectDir });
  assert.ok(found.results.some((row) => row.id === added.memory.id));

  const stats = await client.callTool('memory', { action: 'stats' });
  assert.ok(stats.total > 0);

  await assert.rejects(
    () => client.callTool('memory', { action: 'nope' }),
    /unknown action/,
  );
});

test('add, get and search round trip', async () => {
  const added = await client.callTool('memory_add', {
    content: 'Redis caching uses database 2.',
    title: 'Redis cache db',
    scope: 'project',
    importance: 0.6,
    cwd: projectDir,
  });
  const id = added.memory.id;
  assert.match(id, /^M:[0-9a-f]{12}$/);

  const fetched = await client.callTool('memory_get', { ids: [id] });
  assert.equal(fetched.memories[0].body, 'Redis caching uses database 2.');

  const found = await client.callTool('memory_search', { query: 'redis caching', cwd: projectDir });
  assert.ok(found.results.some((row) => row.id === id));
});

test('update with supersedes marks the old memory', async () => {
  const old = await client.callTool('memory_add', {
    content: 'Auth uses localStorage.',
    title: 'Auth v1',
    scope: 'project',
    cwd: projectDir,
  });
  const fresh = await client.callTool('memory_add', {
    content: 'Auth uses httpOnly cookies.',
    title: 'Auth v2',
    scope: 'project',
    cwd: projectDir,
  });
  const updated = await client.callTool('memory_update', {
    id: fresh.memory.id,
    supersedes: [old.memory.id],
  });
  assert.deepEqual(updated.superseded, [old.memory.id]);

  const fetched = await client.callTool('memory_get', { ids: [old.memory.id] });
  assert.equal(fetched.memories[0].status, 'superseded');
});

test('soft delete and list', async () => {
  const added = await client.callTool('memory_add', {
    content: 'Temporary delete target.',
    scope: 'project',
    cwd: projectDir,
  });
  const deleted = await client.callTool('memory_delete', { id: added.memory.id });
  assert.equal(deleted.deleted, true);

  const list = await client.callTool('memory_list', { scope: 'project', cwd: projectDir });
  assert.ok(!list.memories.some((row) => row.id === added.memory.id));
});

test('memory_outcome records success and failure', async () => {
  const added = await client.callTool('memory_add', {
    content: 'Clear the cache before retrying the build.',
    title: 'Build retry',
    kind: 'lesson',
    scope: 'project',
    cwd: projectDir,
    importance: 0.4,
  });
  assert.equal(added.memory.kind, 'lesson');

  const success = await client.callTool('memory_outcome', {
    id: added.memory.id,
    outcome: 'success',
    note: 'worked',
  });
  assert.equal(success.memory.successCount, 1);
  assert.equal(success.memory.failureCount, 0);

  const failure = await client.callTool('memory_outcome', {
    id: added.memory.id,
    outcome: 'failure',
  });
  assert.equal(failure.memory.successCount, 1);
  assert.equal(failure.memory.failureCount, 1);
});

test('constraints are protected by default', async () => {
  const added = await client.callTool('memory_add', {
    content: 'Never skip the test suite.',
    kind: 'constraint',
    scope: 'project',
    cwd: projectDir,
  });
  assert.equal(added.memory.protected, true);
});

test('stats and export work', async () => {
  const stats = await client.callTool('memory_stats', {});
  assert.ok(stats.total > 0);
  const exported = await client.callTool('memory_export', {});
  assert.ok(exported.count > 0);
  assert.ok(exported.jsonl.split('\n').every((line) => line.startsWith('{')));
});

test('memory_expand lifts any number of memories in one call', async () => {
  const ids = [];
  for (let index = 0; index < 25; index += 1) {
    const added = await client.callTool('memory_add', {
      content: `Bulk memory body ${index}`,
      title: `Bulk ${index}`,
      scope: 'project',
      cwd: projectDir,
      importance: 0.3,
    });
    ids.push(added.memory.id);
  }

  const expanded = await client.callTool('memory_expand', { ids });
  assert.equal(expanded.count, 25);
  assert.deepEqual(expanded.memories.map((memory) => memory.id), ids);
  assert.equal(expanded.memories[7].body, 'Bulk memory body 7');

  const missing = await client.callTool('memory_expand', { ids: [ids[0], 'M:ffffffffffff'] });
  assert.deepEqual(missing.missing, ['M:ffffffffffff']);

  const page = await client.callTool('memory_expand', { scope: 'project', limit: 5, cwd: projectDir });
  assert.ok(page.count <= 5);
  assert.equal(page.next_offset, 5);
});

test('typed slots replace in place through the tool', async () => {
  const first = await client.callTool('memory_add', {
    content: 'Use pnpm.',
    key: 'pkg.manager',
    scope: 'global',
  });
  const second = await client.callTool('memory_add', {
    content: 'Use yarn.',
    key: 'pkg.manager',
    scope: 'global',
  });
  assert.equal(second.replaced, first.memory.id);
  assert.equal(second.memory.id, first.memory.id);
  assert.equal(second.memory.body, 'Use yarn.');
});

test('memory_get and memory_expand mark expansions', async () => {
  const added = await client.callTool('memory_add', {
    content: 'Expansion counter target.',
    scope: 'global',
  });
  await client.callTool('memory_get', { ids: [added.memory.id] });
  const stats = await client.callTool('memory_stats', {});
  assert.ok(stats.expandedTotal >= 1);
});

test('memory_injections and memory_consolidate respond', async () => {
  await client.callTool('memory_add', {
    content: 'Use pnpm for this repository.',
    scope: 'global',
  });
  await client.callTool('memory_add', {
    content: 'Use pnpm for this repo.',
    scope: 'global',
  });
  const consolidated = await client.callTool('memory_consolidate', { threshold: 0.6 });
  assert.equal(consolidated.dryRun, true);
  assert.ok(Array.isArray(consolidated.pairs));

  const injections = await client.callTool('memory_injections', {});
  assert.equal(injections.count, 0);
  assert.ok(Array.isArray(injections.injections));
});

test('memory_project reports the detected project and scope counts', async () => {
  const project = await client.callTool('memory_project', {});
  assert.match(project.scope, /^project:[0-9a-f]{12}$/);
  assert.equal(typeof project.name, 'string');
  assert.equal(typeof project.projectMemories, 'number');
  assert.equal(typeof project.globalMemories, 'number');
  assert.equal(project.scope, `project:${project.projectId}`);
});

test('memory_profile saves and reads the personality snapshot', async () => {
  const saved = await client.callTool('memory_profile', {
    action: 'save',
    user: 'Staff backend engineer.',
    agent: 'Echoes, concise.',
    workstyle: 'Russian, act when safe.',
  });
  assert.equal(saved.complete, true);
  assert.equal(saved.saved.length, 3);

  const got = await client.callTool('memory_profile', {});
  assert.equal(got.complete, true);
  assert.equal(got.sections.find((section) => section.slot === 'profile.user').body, 'Staff backend engineer.');
});

test('memory_handoff saves, reads and clears the project handoff', async () => {
  const saved = await client.callTool('memory_handoff', {
    action: 'save',
    goal: 'Finish the handoff feature.',
    next: 'Run the full test suite.',
  });
  assert.equal(saved.memory.key, 'session.handoff');
  assert.equal(saved.memory.scope.startsWith('project:'), true);

  const got = await client.callTool('memory_handoff', {});
  assert.equal(got.memory.id, saved.memory.id);
  assert.equal(got.stale, false);

  const cleared = await client.callTool('memory_handoff', { action: 'clear' });
  assert.equal(cleared.cleared, true);
});

test('memory_conflicts finds opposite-polarity memories', async () => {
  const positive = await client.callTool('memory_add', {
    content: 'Use pnpm for package management.',
    title: 'Use pnpm',
    scope: 'global',
    importance: 0.8,
  });
  const negative = await client.callTool('memory_add', {
    content: 'Never use pnpm for package management.',
    title: 'Do not use pnpm',
    scope: 'global',
    importance: 0.8,
  });

  const report = await client.callTool('memory_conflicts', { threshold: 0.4 });
  assert.ok(report.possible.some((pair) => (
    (pair.a.id === positive.memory.id && pair.b.id === negative.memory.id)
    || (pair.a.id === negative.memory.id && pair.b.id === positive.memory.id)
  )));
});

test('memory_project_map saves, reads and clears the project map', async () => {
  const saved = await client.callTool('memory_project_map', {
    action: 'save',
    body: '# Project map\n## Layout\nlib/ — core',
  });
  assert.equal(saved.memory.key, 'project.map');
  assert.equal(saved.memory.pinned, true);

  const got = await client.callTool('memory_project_map', {});
  assert.equal(got.memory.id, saved.memory.id);
  assert.equal(got.memory.body.includes('lib/ — core'), true);

  const cleared = await client.callTool('memory_project_map', { action: 'clear' });
  assert.equal(cleared.cleared, true);
});

test('memory_history returns events for a changed memory', async () => {
  const added = await client.callTool('memory_add', {
    content: 'History target old.',
    title: 'History target',
    scope: 'global',
  });
  await client.callTool('memory_update', {
    id: added.memory.id,
    title: 'History target new',
    content: 'History target new body.',
  });

  const history = await client.callTool('memory_history', { id: added.memory.id });
  assert.ok(history.count >= 2);
  assert.ok(history.events.some((event) => event.action === 'update'
    && event.changes.some((change) => change.field === 'title')));
});

test('memory_mode reads and sets the mode', async () => {
  const initial = await client.callTool('memory_mode', {});
  assert.equal(initial.mode, 'sovereign');

  const set = await client.callTool('memory_mode', { action: 'set', mode: 'memory' });
  assert.equal(set.mode, 'memory');
  assert.equal((await client.callTool('memory_mode', {})).mode, 'memory');

  const back = await client.callTool('memory_mode', { action: 'set', mode: 'sovereign' });
  assert.equal(back.mode, 'sovereign');
});

test('unknown tools return a tool error, not a crash', async () => {
  const result = await client.request('tools/call', { name: 'nope', arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /unknown tool/);
});

test('server exits cleanly on stdin close', async () => {
  const code = await client.close();
  assert.equal(code, 0);
});

test('database file was created under the temporary home', () => {
  assert.ok(fs.existsSync(path.join(home, 'memory', 'memory.db')));
});
