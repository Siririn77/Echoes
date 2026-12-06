import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-memory-verify-'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-memory-verify-project-'));
process.env.KIMI_CODE_HOME = home;

const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, message: error.message });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function runNode(script, { args = [], input = '', env = {}, cwd = root } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    cwd,
    env: { ...process.env, ...env },
    timeout: 30000,
  });
  return result;
}

const { openDatabase } = await import('../lib/db.mjs');
const { addMemory } = await import('../lib/store.mjs');
const { projectIdFromCwd } = await import('../lib/paths.mjs');

const projectId = projectIdFromCwd(project);
const db = openDatabase();
const main = addMemory(db, {
  body: 'The user prefers pnpm and asks to avoid npm.',
  title: 'Package manager: pnpm',
  kind: 'preference',
  scope: 'global',
  importance: 0.95,
  pinned: true,
}).memory;
const secondary = [];
for (let index = 0; index < 3; index += 1) {
  secondary.push(addMemory(db, {
    body: `Secondary fact ${index}.`,
    title: `Secondary fact ${index}`,
    scope: 'project',
    projectId,
    importance: 0.4,
  }).memory);
}
const chinese = addMemory(db, {
  body: '部署使用 Docker Compose，配置文件在 /srv/app。',
  title: '部署配置',
  scope: 'project',
  projectId,
  importance: 0.6,
}).memory;
db.close();

check('manifest parses and references existing files', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'kimi.plugin.json'), 'utf8'));
  assert(manifest.name === 'kimi-memory', 'unexpected plugin name');
  assert(manifest.interface.locales === './locales/', 'missing locales declaration');
  for (const locale of ['en-US', 'ru-RU', 'zh-CN']) {
    assert(fs.existsSync(path.join(root, 'locales', `${locale}.json`)), `missing ${locale}`);
  }
  assert(fs.existsSync(path.join(root, manifest.systemPromptPath)), 'missing SYSTEM.md');
  assert(fs.statSync(path.join(root, manifest.systemPromptPath)).size <= 32 * 1024, 'SYSTEM.md too large');
  for (const hook of manifest.hooks) {
    const script = hook.command.replace(/^node\s+/, '');
    assert(fs.existsSync(path.join(root, script)), `missing ${script}`);
  }
  const server = manifest.mcpServers.memory.args[0];
  assert(fs.existsSync(path.join(root, server)), `missing ${server}`);
});

check('session-start hook emits main text and secondary id lines', () => {
  const result = runNode(path.join(root, 'hooks/session-start.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify', cwd: project, source: 'startup' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes(main.body), 'main body missing');
  assert(context.includes('project_name="'), 'project name missing');
  assert(context.includes('<project_scope'), 'project scope section missing');
  assert(context.indexOf('<main_memories>') < context.indexOf('<secondary_memories'), 'wrong section order');
  for (const memory of secondary) {
    assert(context.includes(`${memory.id} — ${memory.title}`), `missing ${memory.id}`);
  }
  assert(context.includes(`${chinese.id} — ${chinese.title}`), 'missing Chinese memory');
});

check('Chinese prompt injection finds the memory', () => {
  const result = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify-cn', cwd: project, prompt: '部署配置文件在哪里？' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes('部署配置'), 'Chinese memory not found');
});

check('user-prompt hook injects relevant id lines', () => {
  const result = runNode(path.join(root, 'hooks/user-prompt.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: JSON.stringify({ session_id: 'verify', cwd: project, prompt: 'what is secondary fact number 1?' }),
  });
  assert(result.status === 0, result.stderr);
  const context = JSON.parse(result.stdout.trim()).hookSpecificOutput.additionalContext;
  assert(context.includes(`M:`) && context.includes('Secondary fact'), 'no relevant line');
  assert(!context.includes('<main_memories>'), 'main section should not repeat');
});

check('MCP server handshake and tools work', () => {
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_add', arguments: { content: 'MCP smoke fact.', title: 'MCP smoke', scope: 'project', cwd: project } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'MCP smoke', cwd: project } } },
  ];
  const result = runNode(path.join(root, 'server/mcp.mjs'), {
    env: { KIMI_CODE_HOME: home },
    input: `${messages.map((message) => JSON.stringify(message)).join('\n')}\n`,
  });
  assert(result.status === 0, result.stderr);
  const responses = result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const byId = new Map(responses.map((response) => [response.id, response]));
  assert(byId.get(1).result.serverInfo.name === 'kimi-memory', 'bad initialize');
  assert(byId.get(2).result.tools.some((tool) => tool.name === 'memory_expand'), 'memory_expand missing');
  const added = JSON.parse(byId.get(3).result.content[0].text);
  assert(added.memory.id.startsWith('M:'), 'add failed');
  const found = JSON.parse(byId.get(4).result.content[0].text);
  assert(found.results.length >= 1, 'search failed');
});

check('CLI stats reads the same database', () => {
  const result = runNode(path.join(root, 'bin/memoryctl.mjs'), {
    args: ['stats', '--json'],
    env: { KIMI_CODE_HOME: home },
  });
  assert(result.status === 0, result.stderr);
  const stats = JSON.parse(result.stdout);
  assert(stats.total >= 6, `unexpected total ${stats.total}`);
});

let failures = 0;
for (const result of results) {
  if (result.ok) {
    console.log(`PASS  ${result.name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${result.name}: ${result.message}`);
  }
}

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(project, { recursive: true, force: true });

console.log(`\n${results.length - failures}/${results.length} checks passed`);
process.exitCode = failures === 0 ? 0 : 1;
