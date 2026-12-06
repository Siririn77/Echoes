import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../../scripts/test-helpers.mjs';

const manifestPath = path.join(repoRoot, 'kimi.plugin.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

test('manifest has required identity fields', () => {
  assert.equal(manifest.name, 'echoes');
  assert.match(manifest.name, /^[A-Za-z0-9_-]+$/);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description);
  assert.ok(manifest.interface?.displayName);
});

test('interface ships English, Russian and Chinese locales', () => {
  assert.equal(manifest.interface.locales, './locales/');
  assert.equal(manifest.interface.defaultLocale, 'en-US');
  for (const locale of ['en-US', 'ru-RU', 'zh-CN']) {
    const file = path.join(repoRoot, 'locales', `${locale}.json`);
    assert.ok(fs.existsSync(file), `missing ${locale}`);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(data.displayName);
    assert.ok(Array.isArray(data.tryPrompts));
    assert.match(data.longDescription, /libSQL/);
  }
});

test('system prompt exists and fits the plugin limit', () => {
  assert.equal(manifest.systemPromptPath, './SYSTEM.md');
  const file = path.join(repoRoot, manifest.systemPromptPath);
  const size = fs.statSync(file).size;
  assert.ok(size > 0);
  assert.ok(size <= 32 * 1024, `SYSTEM.md is ${size} bytes`);
  const content = fs.readFileSync(file, 'utf8');
  assert.match(content, /Project or global/);
  assert.match(content, /ask the user/i);
  assert.match(content, /Learning from outcomes/);
  assert.match(content, /protected/);
});

test('declares the memory MCP server', () => {
  const server = manifest.mcpServers?.memory;
  assert.ok(server);
  assert.equal(server.command, 'node');
  assert.equal(server.cwd, './');
  assert.equal(server.deferred, false);
  assert.ok(server.args.includes('./server/mcp.mjs'));
  assert.ok(fs.existsSync(path.join(repoRoot, 'server/mcp.mjs')));
});

test('declares all five lifecycle hooks with existing scripts', () => {
  const events = manifest.hooks.map((hook) => hook.event);
  assert.deepEqual(events, ['SessionStart', 'UserPromptSubmit', 'Stop', 'PreCompact', 'SessionEnd']);
  for (const hook of manifest.hooks) {
    assert.ok(Number(hook.timeout) > 0);
    const script = hook.command.replace(/^node\s+/, '');
    assert.ok(fs.existsSync(path.join(repoRoot, script)), `missing ${script}`);
  }
});

test('declares commands and skill directories', () => {
  assert.equal(manifest.commands, './commands/');
  assert.equal(manifest.skills, './skills/');
  const commandFiles = fs.readdirSync(path.join(repoRoot, 'commands')).filter((name) => name.endsWith('.md'));
  assert.equal(commandFiles.length, 17);
  for (const name of commandFiles) {
    const content = fs.readFileSync(path.join(repoRoot, 'commands', name), 'utf8');
    assert.ok(content.startsWith('---'));
    assert.match(content, /description:/);
  }
  assert.ok(fs.existsSync(path.join(repoRoot, 'skills/memory/SKILL.md')));
  assert.ok(fs.existsSync(path.join(repoRoot, 'skills/setup/SKILL.md')));
});

test('memory_expand and audit tools are exposed', async () => {
  const { TOOLS } = await import('../../server/tools.mjs');
  const expand = TOOLS.find((entry) => entry.name === 'memory_expand');
  assert.ok(expand);
  assert.equal(expand.inputSchema.properties.limit.maximum, 10000);
  assert.ok(!expand.inputSchema.properties.ids.maxItems);

  for (const name of ['memory_injections', 'memory_consolidate', 'memory_outcome', 'memory_profile', 'memory_handoff', 'memory_conflicts', 'memory_history', 'memory_project_map', 'memory_mode', 'memory_project', 'memory_storage']) {
    assert.ok(TOOLS.some((entry) => entry.name === name), `missing ${name}`);
  }
  const profile = TOOLS.find((entry) => entry.name === 'memory_profile');
  assert.deepEqual(profile.inputSchema.properties.action.enum, ['get', 'save']);
  const handoff = TOOLS.find((entry) => entry.name === 'memory_handoff');
  assert.deepEqual(handoff.inputSchema.properties.action.enum, ['get', 'save', 'clear']);
  const projectMap = TOOLS.find((entry) => entry.name === 'memory_project_map');
  assert.deepEqual(projectMap.inputSchema.properties.action.enum, ['get', 'save', 'clear']);
  const mode = TOOLS.find((entry) => entry.name === 'memory_mode');
  assert.deepEqual(mode.inputSchema.properties.mode.enum, ['memory', 'sovereign']);
  const add = TOOLS.find((entry) => entry.name === 'memory_add');
  assert.ok(add.inputSchema.properties.key);
  assert.ok(add.inputSchema.properties.ttl_days);
});

test('package metadata targets modern Node and declares database drivers', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.ok(!pkg.private, 'package must be publishable');
  assert.ok(pkg.engines.node.includes('22'));
  assert.ok(pkg.dependencies.pg, 'pg driver is missing');
  assert.ok(pkg.dependencies.mysql2, 'mysql2 driver is missing');
  assert.ok(pkg.dependencies['@libsql/client'], 'libSQL driver is missing');
  assert.ok(manifest.keywords.includes('libsql'));
});
