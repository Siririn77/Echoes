import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, tempDir, runNode } from '../../scripts/test-helpers.mjs';

const project = tempDir('echoes-init-project-');
const home = tempDir('echoes-init-home-');

function run(args) {
  return runNode(path.join(repoRoot, 'bin/echoes.mjs'), {
    args,
    env: { KIMI_CODE_HOME: home },
  });
}

test('echoes hosts lists every supported host', () => {
  const result = run(['hosts', '--json']);
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.scope, 'project');
  assert.deepEqual(payload.hosts.map((host) => host.id), ['kimi', 'claude', 'codex', 'gemini', 'cursor', 'opencode']);
});

test('echoes hosts supports user scope', () => {
  const result = run(['hosts', '--scope', 'user', '--json']);
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.scope, 'user');
  assert.ok(payload.hosts.find((host) => host.id === 'claude').configPath.endsWith(path.join('.claude', 'settings.json')));
});

test('echoes init prints a host config without writing', () => {
  const result = run(['init', '--host', 'claude', '--cwd', project, '--json']);
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.host, 'claude');
  assert.equal(payload.files[0].path, path.join(project, '.claude/settings.json'));
  assert.equal(payload.files[0].data.hooks.SessionStart.length, 1);
  assert.equal(fs.existsSync(path.join(project, '.claude/settings.json')), false);
});

test('echoes init --write merges idempotently and writes MCP config', () => {
  const target = path.join(project, '.claude/settings.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify({ custom: { keep: true } }));

  const first = run(['init', '--host', 'claude', '--cwd', project, '--write', '--json']);
  assert.equal(first.status, 0);
  const second = run(['init', '--host', 'claude', '--cwd', project, '--write', '--json']);
  assert.equal(second.status, 0);

  const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(saved.custom.keep, true);
  assert.equal(saved.hooks.SessionStart.length, 1);
  assert.equal(saved.hooks.Stop.length, 1);
  assert.ok(fs.existsSync(path.join(project, '.mcp.json')));

  const mcp = JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.echoes.command, 'node');
  assert.ok(mcp.mcpServers.echoes.args[0].endsWith('server/mcp.mjs'));
});

test('echoes init --host opencode writes a plugin and MCP config', () => {
  const result = run(['init', '--host', 'opencode', '--cwd', project, '--write', '--json']);
  assert.equal(result.status, 0);

  const plugin = fs.readFileSync(path.join(project, '.opencode/plugins/echoes.js'), 'utf8');
  assert.match(plugin, /ctx\.session\.hook\('context'/);
  assert.match(plugin, /experimental\.idle/);

  const config = JSON.parse(fs.readFileSync(path.join(project, 'opencode.json'), 'utf8'));
  assert.equal(config.mcp.servers.echoes.type, 'local');
  assert.ok(config.mcp.servers.echoes.command[0].endsWith('node') || config.mcp.servers.echoes.command[0] === 'node');
});

test('echoes init --uninstall removes only Echoes entries', () => {
  const dir = tempDir('echoes-uninstall-');
  run(['init', '--host', 'claude', '--cwd', dir, '--write', '--json']);

  const settings = path.join(dir, '.claude/settings.json');
  const data = JSON.parse(fs.readFileSync(settings, 'utf8'));
  data.hooks.SessionStart.push({ hooks: [{ type: 'command', command: 'echo custom' }] });
  fs.writeFileSync(settings, JSON.stringify(data, null, 2));

  const first = run(['init', '--host', 'claude', '--cwd', dir, '--uninstall', '--json']);
  assert.equal(first.status, 0);
  const saved = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(saved.hooks.SessionStart.length, 1);
  assert.equal(saved.hooks.SessionStart[0].hooks[0].command, 'echo custom');
  assert.equal(saved.hooks.Stop, undefined);

  const second = run(['init', '--host', 'claude', '--cwd', dir, '--uninstall', '--json']);
  assert.equal(second.status, 0);
});

test('echoes init --uninstall removes the OpenCode plugin', () => {
  const dir = tempDir('echoes-uninstall-opencode-');
  run(['init', '--host', 'opencode', '--cwd', dir, '--write', '--json']);
  const plugin = path.join(dir, '.opencode/plugins/echoes.js');
  assert.equal(fs.existsSync(plugin), true);

  const result = run(['init', '--host', 'opencode', '--cwd', dir, '--uninstall', '--json']);
  assert.equal(result.status, 0);
  assert.equal(fs.existsSync(plugin), false);
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
  assert.equal(config.mcp, undefined);
});

test('echoes init refuses Kimi and missing hosts', () => {
  const kimi = run(['init', '--host', 'kimi', '--json']);
  assert.equal(kimi.status, 1);
  assert.match(kimi.stderr, /Kimi Code loads Echoes as a plugin/);

  const missing = run(['init', '--json']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /requires --host/);
});
