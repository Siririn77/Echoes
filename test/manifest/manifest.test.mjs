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
  assert.equal(commandFiles.length, 18);
  for (const name of commandFiles) {
    const content = fs.readFileSync(path.join(repoRoot, 'commands', name), 'utf8');
    assert.ok(content.startsWith('---'));
    assert.match(content, /description:/);
  }
  assert.ok(fs.existsSync(path.join(repoRoot, 'skills/memory/SKILL.md')));
  assert.ok(fs.existsSync(path.join(repoRoot, 'skills/setup/SKILL.md')));
});

test('memory tool exposes the full action surface and stays compact', async () => {
  const { TOOLS, MEMORY_ACTIONS } = await import('../../server/tools.mjs');
  assert.equal(TOOLS.length, 1);
  const [tool] = TOOLS;
  assert.equal(tool.name, 'memory');
  assert.deepEqual(tool.inputSchema.properties.action.enum, MEMORY_ACTIONS);
  for (const action of ['add', 'update', 'delete', 'search', 'get', 'expand', 'list', 'link', 'stats', 'outcome', 'profile_get', 'profile_save', 'handoff_get', 'handoff_save', 'handoff_clear', 'map_get', 'map_save', 'map_clear', 'mode_get', 'mode_set', 'workspace_get', 'workspace_set', 'project', 'storage', 'episodes', 'distilled', 'export', 'injections', 'consolidate', 'history', 'conflicts']) {
    assert.ok(MEMORY_ACTIONS.includes(action), `missing action ${action}`);
  }
  const schema = tool.inputSchema.properties;
  assert.equal(schema.limit.maximum, 10000);
  assert.ok(schema.gist);
  assert.ok(schema.protected);
  assert.ok(schema.key);
  assert.ok(schema.ttl_days);
  assert.ok(schema.supersedes);
  assert.ok(schema.ids);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.ok(JSON.stringify(TOOLS).length < 7000, `schema is ${JSON.stringify(TOOLS).length} chars`);
});

test('the Kimi manifest version matches the package', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  // Kimi installs by the manifest version, so a stale one ships the old plugin forever.
  assert.equal(manifest.version, pkg.version);
});

test('package metadata targets the Node version the default driver needs', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.ok(!pkg.private, 'package must be publishable');
  // node:sqlite (the default backend) ships from 22.5; promising 20.11 made CI red.
  assert.match(pkg.engines.node, />=22\.5/);
  assert.ok(pkg.dependencies.pg, 'pg driver is missing');
  assert.ok(pkg.dependencies.mysql2, 'mysql2 driver is missing');
  assert.ok(pkg.dependencies['@libsql/client'], 'libSQL driver is missing');
  assert.ok(manifest.keywords.includes('libsql'));
});
