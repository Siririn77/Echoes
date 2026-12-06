import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderHostConfig } from '../../lib/hosts.mjs';
import { tempDir } from '../../scripts/test-helpers.mjs';

const dir = tempDir('echoes-opencode-plugin-');
const fakeHook = path.join(dir, 'fake-hook.mjs');
fs.writeFileSync(fakeHook, [
  "console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: `ctx:${process.argv[2]}` } }));",
  '',
].join('\n'));

process.env.ECHOES_HOOK_ENTRY = fakeHook;
process.env.ECHOES_NODE = process.execPath;

const source = renderHostConfig('opencode', { cwd: dir }).files[0].content;
const pluginPath = path.join(dir, 'echoes-plugin.mjs');
fs.writeFileSync(pluginPath, source);
const plugin = (await import(pathToFileURL(pluginPath).href)).default;

function harness(storage = new Map()) {
  const hooks = {};
  const synthetic = [];
  const ctx = {
    location: { directory: dir },
    storage: {
      async get(key) { return storage.get(key); },
      async set(key, value) { storage.set(key, value); },
    },
    session: {
      hook(name, handler) { hooks[name] = handler; },
      async synthetic(payload) { synthetic.push(payload); },
    },
  };
  return { hooks, synthetic, storage, ctx };
}

test('OpenCode plugin injects session-start once and prompt context after it', async () => {
  const { hooks, storage, ctx } = harness();
  await plugin.setup(ctx);

  const first = [];
  await hooks.context({ sessionID: 's1', kind: 'primary', messages: [], system: first });
  assert.deepEqual(first, [{ type: 'text', text: 'ctx:session-start' }]);

  const second = [];
  await hooks.context({
    sessionID: 's1',
    kind: 'primary',
    messages: [{ role: 'user', parts: [{ text: 'hello there' }] }],
    system: second,
  });
  assert.deepEqual(second, [{ type: 'text', text: 'ctx:user-prompt' }]);
  assert.equal(storage.get('echoes.state.v1').seen.s1, true);
});

test('OpenCode plugin persists session state across reloads', async () => {
  const storage = new Map();
  const first = harness(storage);
  await plugin.setup(first.ctx);
  await first.hooks.context({ sessionID: 's2', kind: 'primary', messages: [], system: [] });

  const second = harness(storage);
  await plugin.setup(second.ctx);
  const system = [];
  await second.hooks.context({ sessionID: 's2', kind: 'primary', messages: [], system });
  assert.deepEqual(system, [{ type: 'text', text: 'ctx:user-prompt' }]);
});

test('OpenCode idle continues at most once per prompt', async () => {
  const { hooks, synthetic, ctx } = harness();
  await plugin.setup(ctx);
  await hooks.context({ sessionID: 's3', kind: 'primary', messages: [], system: [] });
  await hooks['experimental.idle']({ sessionID: 's3' });
  await hooks['experimental.idle']({ sessionID: 's3' });
  assert.equal(synthetic.length, 1);
  assert.equal(synthetic[0].text, 'ctx:stop');

  await hooks.context({
    sessionID: 's3',
    kind: 'primary',
    messages: [{ role: 'user', parts: [{ text: 'a new request' }] }],
    system: [],
  });
  await hooks['experimental.idle']({ sessionID: 's3' });
  assert.equal(synthetic.length, 2);
});
