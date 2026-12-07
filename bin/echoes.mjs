#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { openDatabase, storageStatus, maskTarget } from '../lib/db.mjs';
import { loadConfig, writeConfig } from '../lib/config.mjs';
import { MEMORY_MODES, modeStatus } from '../lib/mode.mjs';
import {
  workspaceStatus,
  configureWorkspace,
  claimLegacyMemories,
  workspaceIdentity,
  visibilityWhere,
} from '../lib/workspace.mjs';
import { dbPath, projectIdFromCwd } from '../lib/paths.mjs';
import {
  addMemory,
  updateMemory,
  deleteMemory,
  getMemories,
  listMemories,
  memoryStats,
  recordOutcome,
  rowToMemory,
  importMemory,
  supersedeMemory,
} from '../lib/store.mjs';
import { searchMemories, findNearDuplicates } from '../lib/search.mjs';
import { proposeMerge } from '../lib/dedupe.mjs';
import { profileStatus } from '../lib/profile.mjs';
import { readHandoff, clearHandoff } from '../lib/handoff.mjs';
import { conflictReport } from '../lib/conflicts.mjs';
import { wordTokens } from '../lib/text.mjs';
import { runDoctor } from '../lib/doctor.mjs';
import { memoryHistory } from '../lib/history.mjs';
import { readProjectMap, clearProjectMap } from '../lib/project-map.mjs';
import { scanRepository, formatScan } from '../lib/repo-scan.mjs';
import { runMaintenance, backupDatabase, backfillGists } from '../lib/maintenance.mjs';
import { efficiencyReport, formatEfficiency } from '../lib/efficiency.mjs';
import { backfillEmbeddings } from '../lib/embeddings.mjs';
import { acceptEdge, curateEdge, edgeCoverage, listEdges, proposeEdge, rejectEdge } from '../lib/links.mjs';
import { suggestLinksFromEntities, writeSuggestions } from '../lib/link-suggest.mjs';
import { llmDistiller, runMemoryCycle } from '../lib/cycle.mjs';
import { applyUpdate, updateStatus } from '../lib/update.mjs';
import { buildSessionStartContext } from '../lib/inject.mjs';
import { recordEpisode } from '../lib/episodes.mjs';
import {
  setupStorage,
  checkStorage,
  describeSetup,
  countLocalSqliteMemories,
  normalizeDriver,
} from '../lib/db/setup.mjs';
import {
  hostStatus,
  normalizeHostId,
  renderHostConfig,
  uninstallHostConfig,
  writeHostConfig,
} from '../lib/hosts.mjs';

const BOOLEAN_FLAGS = new Set([
  'all-projects',
  'json', 'hard', 'pinned', 'include-inactive', 'ssl', 'status', 'check', 'migrate',
  'non-interactive', 'success', 'failure', 'clear', 'deep', 'gists', 'dry-run',
  'write', 'uninstall', 'stale',
]);

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (key === 'no-pinned') {
      flags.pinned = false;
      continue;
    }
    if (key === 'no-migrate') {
      flags.migrate = false;
      continue;
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = value;
      index += 1;
    }
  }
  return { flags, positional };
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printMemoryLine(memory) {
  const pin = memory.pinned ? '*' : ' ';
  const importance = Number(memory.importance).toFixed(2);
  process.stdout.write(`${pin} ${memory.id}  ${memory.status.padEnd(10)} ${memory.kind.padEnd(10)} ${importance}  ${memory.title}\n`);
}

function printMemories(memories) {
  if (memories.length === 0) {
    process.stdout.write('no memories\n');
    return;
  }
  for (const memory of memories) printMemoryLine(memory);
}

function currentIdentity() {
  return workspaceIdentity(loadConfig());
}

const COMMAND_ALIASES = Object.freeze({
  embrace: 'map',
  letgo: 'delete',
  'let-go': 'delete',
  whoami: 'profile',
  baton: 'handoff',
  pulse: 'doctor',
  remember: 'add',
  whisper: 'search',
  story: 'stats',
  confess: 'conflicts',
});

const [rawCommand, ...rest] = process.argv.slice(2);
const command = COMMAND_ALIASES[String(rawCommand ?? '').toLowerCase()] || rawCommand;
const { flags, positional } = parseFlags(rest);

function context() {
  return {
    projectId: projectIdFromCwd(process.cwd()),
    sessionId: flags.session || null,
  };
}

function numeric(value) {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function chooseKeeper(left, right) {
  if (left.protected !== right.protected) return left.protected ? left : right;
  if (left.pinned !== right.pinned) return left.pinned ? left : right;
  if (left.importance !== right.importance) return left.importance > right.importance ? left : right;
  return Date.parse(left.updatedAt) >= Date.parse(right.updatedAt) ? left : right;
}

const STALE_DIFF_TOKENS = new Set([
  'not', 'no', 'never', 'none', 'without', 'avoid', 'use', 'uses', 'used', 'using',
  'kein', 'keine', 'nicht', 'don', 'doesn', 'didn', 'isn', 'wasn', 'weren',
  'не', 'нет', 'никогда', 'нельзя', 'без',
]);

function differsOnlyByNegation(left, right) {
  const leftTokens = new Set(wordTokens(left));
  const rightTokens = new Set(wordTokens(right));
  const diff = new Set([...leftTokens].filter((token) => !rightTokens.has(token)));
  for (const token of rightTokens) if (!leftTokens.has(token)) diff.add(token);
  if (diff.size === 0) return false;
  return [...diff].every((token) => STALE_DIFF_TOKENS.has(token));
}

function write(text) {
  process.stdout.write(`${text}\n`);
}

function hiddenQuestion(prompt) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(prompt);
    let value = '';
    const wasRaw = stdin.isRaw;
    const finish = (result) => {
      stdin.removeListener('data', onData);
      if (stdin.setRawMode) stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      stdout.write('\n');
      resolve(result);
    };
    const onData = (chunk) => {
      for (const char of String(chunk)) {
        if (char === '\n' || char === '\r' || char === '\u0004') {
          finish(value);
          return;
        }
        if (char === '\u0003') {
          finish('');
          process.exit(130);
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };
    if (stdin.setRawMode) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
  });
}

function setupOptionsFromFlags() {
  return {
    driver: flags.driver,
    url: typeof flags.url === 'string' ? flags.url : undefined,
    host: typeof flags.host === 'string' ? flags.host : undefined,
    port: flags.port !== undefined ? numeric(flags.port) : undefined,
    database: typeof flags.database === 'string' ? flags.database : undefined,
    user: typeof flags.user === 'string' ? flags.user : undefined,
    password: typeof flags.password === 'string' ? flags.password : undefined,
    authToken: typeof flags.token === 'string'
      ? flags.token
      : (typeof flags['auth-token'] === 'string' ? flags['auth-token'] : undefined),
    ssl: flags.ssl === true,
    sqliteFile: typeof flags.file === 'string' ? flags.file : undefined,
    migrateFromSqlite: flags.migrate === true,
  };
}

async function interactiveSetup() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question, fallback = '') => {
    const answer = await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `);
    const value = String(answer ?? '').trim();
    return value || fallback;
  };
  let options;
  try {
    write('');
    write('Echoes — workspace mode');
    write('');
    write('  1) Single user  private memory for one person (default)');
    write('  2) Team         shared project memory with owner, team and role');
    write('');
    const workspaceChoice = (await ask('Choose the workspace mode', '1')).trim();
    if (workspaceChoice === '2') {
      const user = await ask('Your name');
      const team = await ask('Team name');
      const roleChoice = (await ask('Role: 1) admin 2) member 3) reader', '2')).trim();
      const role = roleChoice === '1' ? 'admin' : roleChoice === '3' ? 'reader' : 'member';
      configureWorkspace({ mode: 'team', user, team, role });
    } else {
      const user = await ask('Your name', 'local');
      configureWorkspace({ mode: 'single', user, role: 'admin' });
    }

    write('');
    write('Echoes — storage setup');
    write('');
    write('  1) SQLite    local file, no server (default)');
    write('  2) libSQL    Turso or a local libSQL file (remote SQLite)');
    write('  3) PostgreSQL remote server');
    write('  4) MySQL      remote server');
    write('  5) MariaDB    remote server');
    write('');
    const choice = await ask('Choose the backend', '1');
    const map = { 1: 'sqlite', 2: 'libsql', 3: 'postgres', 4: 'mysql', 5: 'mariadb' };
    const driver = map[choice] || normalizeDriver(choice);

    if (driver === 'sqlite') {
      const file = await ask('SQLite file', dbPath());
      rl.close();
      const result = await setupStorage({ driver: 'sqlite', sqliteFile: file });
      printSetupResult(result);
      return;
    }

    if (driver === 'libsql') {
      options = { driver };
      options.url = await ask('libSQL URL (libsql://, https:// or file:)');
      rl.close();
      options.authToken = (await hiddenQuestion('Auth token (input hidden; empty for local file): ')) || undefined;
    } else {
      const mode = await ask('Connection method: 1) URL, 2) host/port/user/password', '2');
      options = { driver };
      if (mode === '1') {
        rl.close();
        options.url = await hiddenQuestion('Connection URL (input hidden, password may be included): ');
      } else {
        options.host = await ask('Host', 'localhost');
        options.port = Number(await ask('Port', driver === 'postgres' ? '5432' : '3306'));
        options.database = await ask('Database name');
        options.user = await ask('User');
        rl.close();
        options.password = await hiddenQuestion('Password (input hidden): ');
      }
    }
  } finally {
    if (!rl.closed) rl.close();
  }

  if (!options) return;

  if (options.driver !== 'libsql') {
    const secure = (await askSafe('Use SSL/TLS? (y/N)', 'n')).toLowerCase().startsWith('y');
    options.ssl = secure;
  }

  const localCount = await countLocalSqliteMemories();
  if (localCount > 0) {
    const migrate = (await askSafe(`Import ${localCount} existing SQLite memories into this database? (Y/n)`, 'y'))
      .toLowerCase();
    options.migrateFromSqlite = !migrate.startsWith('n');
  }

  const result = await setupStorage(options);
  printSetupResult(result);
}

async function askSafe(question, fallback) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `);
    return String(answer ?? '').trim() || fallback;
  } finally {
    rl.close();
  }
}

function printSetupResult(result) {
  const workspace = workspaceStatus(loadConfig());
  write('');
  write(`Connected: ${result.driver} at ${result.target}`);
  if (result.info?.server) write(`Server: ${result.info.server}`);
  write(`Schema version: ${result.info?.schemaVersion ?? 'unknown'}`);
  if (result.migrationSource) {
    write(`Imported ${result.migrated} memories from ${result.migrationSource} (skipped ${result.migrationSkipped})`);
  }
  write(`Workspace: ${workspace.mode}${workspace.team ? ` / ${workspace.team}` : ''} (${workspace.user}, ${workspace.role})`);
  write(`Config saved: ${result.configFile}`);
  write('Echoes storage is ready.');
  write('Next: run /echoes:profile to record who you are and how the agent should work with you.');
}

async function setupCommand() {
  if (flags.status) {
    const status = storageStatus();
    const details = describeSetup();
    const payload = { ...status, target: maskTarget(status.target), storage: details, workspace: workspaceStatus(loadConfig()) };
    if (flags.json) printJson(payload);
    else {
      write(`driver:     ${status.driver}`);
      write(`target:     ${maskTarget(status.target)}`);
      write(`configured: ${status.configured ? 'yes' : 'no'}`);
      write(`source:     ${status.source}`);
      write(`config:     ${status.configFile}`);
      const ws = payload.workspace;
      write(`workspace:  ${ws.mode}${ws.team ? ` / ${ws.team}` : ''} (${ws.user}, ${ws.role})`);
      if (details.activeProject) write(`project:    ${details.activeProject.name || details.activeProject.projectId}`);
    }
    return;
  }

  if (flags.check) {
    const result = await checkStorage();
    if (flags.json) printJson(result);
    else {
      write(`driver: ${result.driver}`);
      write(`target: ${result.target}`);
      if (result.ok) {
        write(`status: ok (${result.memories} memories, ${result.episodes} episodes)`);
      } else {
        write(`status: failed — ${result.error}`);
        process.exitCode = 1;
      }
    }
    return;
  }

  if (!flags.driver && process.stdin.isTTY && !flags['non-interactive']) {
    await interactiveSetup();
    return;
  }

  if (!flags.driver) {
    throw new Error('non-interactive setup requires --driver sqlite|libsql|postgres|mysql|mariadb (run "echoes setup" in a terminal for the wizard)');
  }

  const result = await setupStorage(setupOptionsFromFlags());
  if (flags.workspace) {
    configureWorkspace({
      mode: flags.workspace,
      user: flags.user,
      team: flags.team,
      role: flags.role,
    });
    const db = await openDatabase();
    await claimLegacyMemories(db, workspaceIdentity(loadConfig()));
    await db.close();
  }
  if (flags.json) printJson(result);
  else printSetupResult(result);
}

async function storageCommand() {
  const status = storageStatus();
  const details = describeSetup();
  const result = await checkStorage();
  return { ...status, target: maskTarget(status.target), storage: details, connection: result };
}

function commandCwd() {
  return typeof flags.cwd === 'string' ? path.resolve(flags.cwd) : process.cwd();
}

function hostsCommand() {
  const scope = flags.scope === 'user' ? 'user' : 'project';
  const rows = hostStatus({ scope, cwd: commandCwd() });
  if (flags.json) {
    printJson({ scope, hosts: rows });
    return;
  }
  write(`host         detected  configured  path (${scope})`);
  for (const row of rows) {
    const mark = row.detected ? '*' : ' ';
    const state = row.id === 'kimi' ? 'plugin' : (row.configured ? 'yes' : 'no');
    write(`${mark} ${row.id.padEnd(11)} ${state.padEnd(9)} ${row.configPath || '-'}`);
  }
  write('');
  write('* current session host');
}

async function initCommand() {
  if (!flags.host || flags.host === true) {
    throw new Error('echoes init requires --host claude|codex|gemini|cursor|opencode');
  }
  if (flags.uninstall && flags.write) {
    throw new Error('--uninstall and --write are mutually exclusive');
  }
  const host = normalizeHostId(flags.host);
  const scope = flags.scope === 'user' ? 'user' : 'project';
  const result = renderHostConfig(host, { scope, cwd: commandCwd() });
  if (flags.uninstall) {
    const removed = uninstallHostConfig(result);
    if (flags.json) printJson({ ...result, removed: removed.removed, skipped: removed.skipped });
    else {
      write(`removed from ${result.host} (${result.scope})`);
      for (const file of removed.removed) write(`removed: ${file}`);
      for (const file of removed.skipped) write(`skipped: ${file}`);
    }
    return;
  }
  let written = [];
  if (flags.write) written = writeHostConfig(result).written;

  if (flags.json) {
    printJson({ ...result, written });
    return;
  }

  write(`${result.host} (${result.scope})`);
  for (const file of result.files) {
    write(`${file.label}: ${file.path}`);
    if (!flags.write && file.format === 'json') write(JSON.stringify(file.data, null, 2));
  }
  if (result.mcpToml) {
    write('');
    write('MCP server (add to config.toml):');
    write(result.mcpToml);
  }
  for (const note of result.notes) write(`note: ${note}`);
  write(written.length > 0 ? `written: ${written.join(', ')}` : 'dry run — add --write to update these files');
}

async function run() {
  switch (command) {
    case 'help':
    case undefined:
      write(`Echoes — persistent memory for AI agents

Usage:
  echoes setup [--driver sqlite|libsql|postgres|mysql|mariadb] [--url URL] [--host H] [--port P]
                 [--database DB] [--user U] [--password P] [--token T] [--ssl] [--migrate] [--json]
  echoes setup --status [--json]
  echoes setup --check [--json]
  echoes storage [--json]
  echoes hosts [--json]
  echoes init --host claude|codex|gemini|cursor|opencode [--scope project|user] [--write|--uninstall] [--cwd PATH] [--json]
  echoes doctor [--deep] [--json]
  echoes mode [memory|sovereign] [--json]
  echoes workspace [--workspace single|team] [--user NAME] [--team TEAM] [--role admin|member|reader] [--json]
  echoes scan [--cwd PATH] [--max-files N] [--json]
  echoes list [--scope global|project|session] [--kind K] [--status S] [--limit N] [--json]
  echoes search <query> [--limit N] [--kind K] [--json]
  echoes get <id...> [--json]
  echoes add <content> [--title T] [--kind K] [--scope S] [--importance N] [--visibility private|shared] [--pinned] [--json]
  echoes edit <id> [--title T] [--content C] [--kind K] [--importance N] [--visibility private|shared] [--pinned|--no-pinned] [--status S]
  echoes delete <id> [--hard]
  echoes update [--apply] [--json]
  echoes context [--project P] [--query Q] [--limit N] [--json]
  echoes episode --user TEXT [--assistant TEXT] [--session S] [--json]
  echoes cycle [--project P] [--dry-run] [--distill=false|--graph=false|--maintain=false] [--json]
  echoes links [list|coverage|suggest|add|propose|accept|reject] [src dst] [--relation R] [--note TEXT] [--project P] [--write] [--json]
  echoes stats [--json]
  echoes efficiency [--days N] [--json]
  echoes embed [--limit N] [--json]
  echoes profile [--json]
  echoes handoff [--clear] [--json]
  echoes map [--clear] [--json]
  echoes conflicts [--threshold N] [--limit N] [--json]
  echoes outcome <id> --success|--failure [--note N] [--json]
  echoes export [file] [--file F]
  echoes import <file> [--format jsonl|json]
  echoes log [id] [--limit N] [--json]
  echoes history [id] [--since ISO] [--limit N] [--json]
  echoes injections [--session S] [--limit N] [--json]
  echoes consolidate [--apply] [--mode supersede|llm|stale] [--stale] [--threshold N] [--json]
  echoes backup [--keep N] [--json]
  echoes maintain [--gists] [--limit N] [--dry-run] [--json]
  echoes vacuum

Run "echoes setup" without flags in a terminal to choose a database interactively.

libSQL/Turso examples:
  echoes setup --driver libsql --url "libsql://db-name.turso.io" --token "..." --json
  echoes setup --driver libsql --url "file:/path/to/memory.db" --json
  ECHOES_LIBSQL_URL=... ECHOES_LIBSQL_AUTH_TOKEN=... echoes storage --json

Whimsy:
  echoes embrace  — build or refresh the project map (alias: map)
  echoes letgo    — forget a memory by ID (alias: delete)
  echoes whoami   — show the personality snapshot (alias: profile)
  echoes baton    — save the session handoff (alias: handoff)
  echoes pulse    — health check (alias: doctor)
  echoes remember — save a memory (alias: add)
  echoes whisper  — search memories (alias: search)
  echoes story    — the story so far (alias: stats)
  echoes confess  — review contradictions (alias: conflicts)
`);
      return;

    case 'setup':
      await setupCommand();
      return;

    case 'hosts':
      hostsCommand();
      return;

    case 'init':
      await initCommand();
      return;

    case 'storage': {
      const payload = await storageCommand();
      if (flags.json) printJson(payload);
      else {
        write(`driver:  ${payload.driver}`);
        write(`target:  ${payload.target}`);
        write(`healthy: ${payload.connection.ok ? 'yes' : 'no'}`);
        if (payload.connection.ok) {
          write(`records: ${payload.connection.memories} memories, ${payload.connection.episodes} episodes`);
        } else {
          write(`error:   ${payload.connection.error}`);
          process.exitCode = 1;
        }
      }
      return;
    }

    case 'doctor': {
      let db;
      try {
        db = await openDatabase();
      } catch (error) {
        const payload = { ok: false, error: error.message };
        if (flags.json) printJson(payload);
        else write(`FAIL  ${error.message}`);
        process.exitCode = 1;
        return;
      }
      try {
        const report = await runDoctor(db, {
          config: loadConfig(),
          projectId: context().projectId,
          deep: Boolean(flags.deep),
        });
        if (flags.json) printJson(report);
        else {
          write(`ok:      ${report.ok ? 'yes' : 'no'}`);
          write(`driver:  ${report.driver}`);
          write(`target:  ${report.target}`);
          write(`schema:  ${report.schemaVersion} (expected ${report.expectedSchemaVersion})`);
          write('');
          for (const check of report.checks) {
            write(`${check.ok ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);
          }
          if (report.warnings.length > 0) {
            write('');
            write('warnings:');
            for (const warning of report.warnings) write(`- ${warning}`);
          }
        }
        if (!report.ok) process.exitCode = 1;
      } finally {
        await db.close();
      }
      return;
    }

    case 'mode': {
      const requested = positional[0];
      if (!requested) {
        const status = modeStatus(loadConfig());
        if (flags.json) printJson(status);
        else {
          write(`mode: ${status.mode} — ${status.label}`);
          write(status.description);
          write('');
          write('memory     — optional memory aid: injection and tools, no auto-capture or learning nudges');
          write('sovereign  — canonical memory: auto-capture, learning nudges, profile, map and handoff (default)');
        }
        return;
      }
      if (!MEMORY_MODES.includes(requested)) {
        throw new Error('usage: echoes mode memory|sovereign [--json]');
      }
      const file = writeConfig({ mode: requested });
      const status = modeStatus(loadConfig());
      if (flags.json) printJson({ ...status, configFile: file });
      else write(`mode: ${status.mode} — ${status.label} (saved to ${file})`);
      return;
    }

    case 'workspace': {
      const requested = typeof flags.workspace === 'string' ? flags.workspace : null;
      if (!requested) {
        const status = workspaceStatus(loadConfig());
        if (flags.json) printJson(status);
        else {
          write(`workspace: ${status.mode}`);
          write(`user:      ${status.user}`);
          write(`team:      ${status.team || '(none)'}`);
          write(`role:      ${status.role}`);
          write(`configured: ${status.configured ? 'yes' : 'no'}`);
        }
        return;
      }
      const status = configureWorkspace({
        mode: requested,
        user: flags.user,
        team: flags.team,
        role: flags.role,
      });
      const db = await openDatabase();
      const claimed = await claimLegacyMemories(db, workspaceIdentity(loadConfig()));
      await db.close();
      if (flags.json) printJson({ ...status, claimed });
      else {
        write(`workspace: ${status.mode}`);
        write(`user:      ${status.user}`);
        write(`team:      ${status.team || '(none)'}`);
        write(`role:      ${status.role}`);
        if (claimed.claimed || claimed.renamed || claimed.shared) {
          write(`claimed:   ${claimed.claimed} memories, ${claimed.renamed} slots renamed, ${claimed.shared} shared`);
        }
      }
      return;
    }

    case 'scan': {
      const brief = scanRepository(
        typeof flags.cwd === 'string' ? flags.cwd : process.cwd(),
        { maxFiles: numeric(flags['max-files']) },
      );
      if (flags.json) printJson(brief);
      else write(formatScan(brief));
      return;
    }

    default:
      break;
  }

  const db = await openDatabase();
  try {
    switch (command) {
      case 'list': {
        const ctx = context();
        const filter = {
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          kind: flags.kind,
          status: flags.status || 'active',
          limit: numeric(flags.limit) ?? 50,
          offset: numeric(flags.offset) ?? 0,
          includeDeleted: Boolean(flags['include-inactive']),
          identity: currentIdentity(),
        };
        if (flags.scope) filter.scope = flags.scope;
        if (flags.key) filter.key = flags.key;
        const memories = await listMemories(db, filter);
        if (flags.json) printJson({ count: memories.length, memories });
        else printMemories(memories);
        return;
      }

      case 'search': {
        const query = positional.join(' ') || flags.query;
        if (!query) throw new Error('usage: echoes search <query> [--limit N] [--json]');
        const ctx = context();
        const results = await searchMemories(db, {
          query,
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          kind: flags.kind,
          limit: numeric(flags.limit) ?? 10,
          includeInactive: Boolean(flags['include-inactive']),
          identity: currentIdentity(),
        });
        if (flags.json) {
          printJson(results.map(({ memory, score, relevance }) => ({
            score: Number(score.toFixed(3)),
            relevance: Number(relevance.toFixed(3)),
            memory,
          })));
        } else {
          for (const { memory, score } of results) {
            process.stdout.write(`${score.toFixed(3)} ${memory.id}  ${memory.title}\n`);
          }
          if (results.length === 0) process.stdout.write('no matches\n');
        }
        return;
      }

      case 'get': {
        if (positional.length === 0) throw new Error('usage: echoes get <id...> [--json]');
        const memories = await getMemories(db, positional, { identity: currentIdentity() });
        if (flags.json) printJson({ memories });
        else {
          for (const memory of memories) {
            process.stdout.write(`${memory.id} [${memory.status}] ${memory.kind} ${memory.scope} importance=${memory.importance}\n${memory.title}\n${memory.body}\n\n`);
          }
          if (memories.length === 0) process.stdout.write('not found\n');
        }
        return;
      }

      case 'add': {
        const content = flags.content || positional.join(' ');
        if (!content) throw new Error('usage: echoes add <content> [--title T] [--kind K] [--scope global|project|session] [--importance N] [--visibility private|shared] [--pinned]');
        const ctx = context();
        const { memory, deduplicated, replaced, mergedInto, similarity, warnings } = await addMemory(db, {
          body: content,
          title: flags.title,
          kind: flags.kind || 'fact',
          scope: flags.scope || 'project',
          importance: numeric(flags.importance),
          confidence: numeric(flags.confidence),
          tags: typeof flags.tags === 'string' ? flags.tags.split(',').map((tag) => tag.trim()).filter(Boolean) : [],
          pinned: Boolean(flags.pinned),
          key: flags.key,
          ttlDays: numeric(flags['ttl-days']),
          agent: flags.agent,
          visibility: typeof flags.visibility === 'string' ? flags.visibility : undefined,
          identity: currentIdentity(),
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
        });
        if (flags.json) printJson({ memory, deduplicated, replaced, mergedInto, similarity, warnings });
        else process.stdout.write(`${mergedInto ? 'merged' : deduplicated ? 'exists' : replaced ? 'replaced' : 'added'} ${memory.id}  ${memory.title}\n`);
        return;
      }

      case 'edit': {
        const id = positional[0];
        if (!id) throw new Error('usage: echoes edit <id> [--title T] [--content C] [--kind K] [--importance N] [--visibility private|shared] [--pinned|--no-pinned] [--status S]');
        const patch = {};
        if (flags.title !== undefined) patch.title = flags.title;
        if (flags.content !== undefined) patch.body = flags.content;
        if (flags.visibility !== undefined) patch.visibility = flags.visibility;
        if (flags.kind !== undefined) patch.kind = flags.kind;
        if (flags.importance !== undefined) patch.importance = numeric(flags.importance);
        if (flags.confidence !== undefined) patch.confidence = numeric(flags.confidence);
        if (flags.pinned !== undefined) patch.pinned = flags.pinned;
        if (flags.status !== undefined) patch.status = flags.status;
        if (flags.key !== undefined) patch.key = flags.key;
        if (flags['ttl-days'] !== undefined) patch.ttlDays = numeric(flags['ttl-days']);
        const { memory } = await updateMemory(db, id, patch, { identity: currentIdentity() });
        if (flags.json) printJson({ memory });
        else process.stdout.write(`updated ${memory.id}  ${memory.title}\n`);
        return;
      }

      case 'delete': {
        const id = positional[0];
        if (!id) throw new Error('usage: echoes delete <id> [--hard]');
        const result = await deleteMemory(db, id, { hard: Boolean(flags.hard), identity: currentIdentity() });
        if (flags.json) printJson(result);
        else process.stdout.write(`deleted ${result.id}${result.hard ? ' (hard)' : ''}\n`);
        return;
      }

      case 'profile': {
        const profile = await profileStatus(db, { identity: currentIdentity() });
        if (flags.json) printJson(profile);
        else {
          if (profile.complete) write('Profile is complete.');
          else write(`Profile is incomplete; missing: ${profile.missing.join(', ')}`);
          for (const section of profile.sections) {
            write('');
            write(`${section.slot} — ${section.title}`);
            write(section.body || '(not set)');
          }
        }
        return;
      }

      case 'handoff': {
        const ctx = context();
        if (flags.clear) {
          const result = await clearHandoff(db, { projectId: ctx.projectId, identity: currentIdentity() });
          if (flags.json) printJson(result);
          else write(result.cleared ? `cleared ${result.id}` : 'no handoff');
          return;
        }
        const config = loadConfig();
        const handoff = await readHandoff(db, {
          projectId: ctx.projectId,
          staleDays: config.handoffStaleDays,
          identity: currentIdentity(),
        });
        if (flags.json) printJson(handoff ?? { handoff: null });
        else if (!handoff) write('no handoff');
        else {
          write(`handoff ${handoff.memory.id}${handoff.stale ? ' (stale)' : ''}`);
          write(`updated: ${handoff.memory.updatedAt}`);
          write('');
          write(handoff.memory.body);
        }
        return;
      }

      case 'map': {
        const ctx = context();
        if (flags.clear) {
          const result = await clearProjectMap(db, { projectId: ctx.projectId, identity: currentIdentity() });
          if (flags.json) printJson(result);
          else write(result.cleared ? `cleared ${result.id}` : 'no project map');
          return;
        }
        const map = await readProjectMap(db, {
          projectId: ctx.projectId,
          staleDays: loadConfig().projectMapStaleDays,
          identity: currentIdentity(),
        });
        if (flags.json) printJson(map ?? { map: null });
        else if (!map) write('no project map');
        else {
          write(`project map ${map.memory.id}${map.stale ? ' (stale)' : ''}`);
          write(`updated: ${map.memory.updatedAt}`);
          write('');
          write(map.memory.body);
        }
        return;
      }

      case 'conflicts': {
        const ctx = context();
        const report = await conflictReport(db, {
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          limit: numeric(flags.limit) ?? 50,
          threshold: numeric(flags.threshold) ?? 0.55,
          identity: currentIdentity(),
        });
        if (flags.json) printJson(report);
        else {
          for (const link of report.explicit) {
            write(`explicit ${link.src} <-> ${link.dst}  ${link.srcTitle} / ${link.dstTitle}`);
          }
          for (const pair of report.possible) {
            write(`possible ${pair.a.id} <-> ${pair.b.id}  ${pair.similarity}  ${pair.a.title} / ${pair.b.title}`);
          }
          if (report.counts.explicit + report.counts.possible === 0) write('no conflicts');
        }
        return;
      }

      case 'context': {
        const ctx = context();
        const projectId = typeof flags.project === 'string' ? flags.project : ctx.projectId;
        const config = loadConfig();
        const built = await buildSessionStartContext(db, { projectId, sessionId: ctx.sessionId, cwd: process.cwd(), config });
        let text = built.context || '';
        if (typeof flags.query === 'string' && flags.query.trim()) {
          const hits = await searchMemories(db, {
            query: flags.query,
            includeInactive: false,
            limit: numeric(flags.limit) || 6,
            ...(flags['all-projects'] ? {} : { projectId, identity: currentIdentity() }),
          });
          const lines = hits.map((hit) => {
            const item = hit.memory || hit;
            return `- [${item.id}] ${String(item.body || '').replace(/\s+/g, ' ').slice(0, 220)}`;
          });
          if (lines.length) text = `<recalled>\n${lines.join('\n')}\n</recalled>\n${text}`;
        }
        if (flags.json) printJson({ text, ids: built.ids, layers: built.layers });
        else write(text || '(no context)');
        break;
      }
      case 'episode': {
        const ctx = context();
        const result = await recordEpisode(db, {
          sessionId: ctx.sessionId || 'cli',
          projectId: typeof flags.project === 'string' ? flags.project : ctx.projectId,
          userPrompt: typeof flags.user === 'string' ? flags.user : '',
          responseText: typeof flags.assistant === 'string' ? flags.assistant : '',
        });
        if (flags.json) printJson(result);
        else write(result.episode ? `episode ${result.episode.id}` : 'episode deduplicated');
        break;
      }
      case 'update': {
        const config = loadConfig();
        const status = await updateStatus(db, { config });
        if (flags.apply) {
          const result = await applyUpdate(db, { config });
          if (flags.json) printJson({ status, result });
          else write(result.applied ? `updated ${result.before} -> ${result.after}` : `not applied: ${result.reason || 'already current'}`);
          break;
        }
        if (flags.json) printJson(status);
        else if (status.available) {
          write(`update available: ${status.current} -> ${status.latest}${status.behind ? ` (${status.behind} commits behind)` : ''}`);
          write('run: echoes update --apply');
        } else write(`up to date${status.current ? ` (${status.current})` : ''}${status.cached ? ' [checked recently]' : ''}`);
        break;
      }
      case 'cycle': {
        const ctx = context();
        const report = await runMemoryCycle(db, {
          config: loadConfig(),
          projectId: typeof flags.project === 'string' ? flags.project : ctx.projectId,
          sessionId: ctx.sessionId,
          distill: flags.distill !== false,
          graphify: flags.graph !== false,
          maintain: flags.maintain !== false,
          dryRun: Boolean(flags['dry-run']),
          distiller: flags.llm ? llmDistiller(loadConfig()) : null,
        });
        if (flags.json) printJson(report);
        else {
          write(`cycle: ${report.seconds}s${report.dryRun ? ' (dry run)' : ''}`);
          write(`  distilled: ${report.distilled.episodes} episodes -> ${report.distilled.memories} memories (${report.distilled.skipped} without candidates)`);
          write(`  graph: ${report.graph.entities} entities, ${report.graph.proposed} proposals queued, ${report.graph.pending} pending, coverage ${(report.graph.coverage?.share * 100 || 0).toFixed(1)}%`);
          write(`  maintenance: ${report.maintenance ? 'ran' : 'skipped'}`);
        }
        break;
      }
      case 'links': {
        const action = positional[0] || 'list';
        if (action === 'coverage') {
          const ctx = context();
          const coverage = await edgeCoverage(db, { projectId: ctx.projectId });
          if (flags.json) printJson(coverage);
          else write(`curated edges cover ${coverage.covered}/${coverage.total} memories (${(coverage.share * 100).toFixed(1)}%)`);
          break;
        }
        if (action === 'suggest') {
          const ctx = context();
          const projectId = typeof flags.project === 'string' ? flags.project : ctx.projectId;
          const suggestions = await suggestLinksFromEntities(db, { projectId, limit: Number(flags.limit) || 500 });
          const written = flags.write ? await writeSuggestions(db, suggestions) : 0;
          if (flags.json) printJson({ ...suggestions, written });
          else {
            write(`entities: ${suggestions.entities}  proposed: ${suggestions.proposed}  skipped groups: ${suggestions.skipped}`);
            suggestions.written.slice(0, 10).forEach((edge) => write(`  ${edge.src} -> ${edge.dst} (${edge.note})`));
            write(written > 0 ? `written: ${written}` : 'dry run — add --write to queue these as proposals');
          }
          break;
        }
        if (action === 'list') {
          const rows = await listEdges(db, { origin: typeof flags.origin === 'string' ? flags.origin : null, limit: Number(flags.limit) || 50 });
          if (flags.json) printJson(rows);
          else if (rows.length === 0) write('no edges');
          else rows.forEach((row) => write(`${row.origin.padEnd(9)} ${row.src} -> ${row.dst} (${row.relation})${row.note ? ` — ${row.note}` : ''}`));
          break;
        }
        if (action === 'add' || action === 'propose') {
          const [src, dst] = positional.slice(1);
          const edge = action === 'add'
            ? await curateEdge(db, { src, dst, relation: flags.relation || 'relates_to', note: flags.note, by: flags.by || 'user' })
            : await proposeEdge(db, { src, dst, relation: flags.relation || 'relates_to', note: flags.note, by: flags.by || 'agent' });
          if (flags.json) printJson(edge);
          else write(`${edge.origin}: ${edge.src} -> ${edge.dst}`);
          break;
        }
        if (action === 'accept' || action === 'reject') {
          const [src, dst] = positional.slice(1);
          const call = action === 'accept' ? acceptEdge : rejectEdge;
          const edge = await call(db, { src, dst, relation: flags.relation || 'relates_to', by: flags.by || 'user' });
          if (flags.json) printJson(edge);
          else write(`${edge.origin}: ${edge.src} -> ${edge.dst}`);
          break;
        }
        throw new Error('usage: echoes links [list|coverage|suggest|add|propose|accept|reject] <src> <dst> [--relation R] [--note TEXT]');
      }
      case 'stats': {
        const stats = await memoryStats(db);
        if (flags.json) printJson(stats);
        else {
          write(`total: ${stats.total}`);
          for (const [status, count] of Object.entries(stats.byStatus)) {
            process.stdout.write(`  ${status}: ${count}\n`);
          }
          process.stdout.write(`pinned: ${stats.pinned}\nprotected: ${stats.protected}\nlessons: ${stats.lessons}\nprocedures: ${stats.procedures}\nfailed: ${stats.failed}\nprojects: ${stats.projects}\nepisodes: ${stats.episodes} (raw ${stats.rawEpisodes})\ninjections: ${stats.injections}\ndb: ${stats.dbBytes ?? 'n/a'} bytes\ndriver: ${stats.driver}\n`);
        }
        return;
      }

      case 'embed': {
        const result = await backfillEmbeddings(db, { config: loadConfig(), limit: numeric(flags.limit) });
        if (flags.json) printJson(result);
        else if (!result.enabled) {
          write('embeddings are disabled; set "embeddings": { "enabled": true } in config.json');
        } else {
          write(`embedded ${result.embedded}, failed ${result.failed}, model ${result.model}`);
        }
        return;
      }

      case 'efficiency': {
        const report = await efficiencyReport(db, { days: numeric(flags.days) ?? 0 });
        if (flags.json) printJson(report);
        else process.stdout.write(`${formatEfficiency(report)}\n`);
        return;
      }

      case 'outcome': {
        const id = positional[0];
        if (!id) throw new Error('usage: echoes outcome <id> --success|--failure [--note N]');
        const outcome = flags.success ? 'success' : flags.failure ? 'failure' : null;
        if (!outcome) throw new Error('outcome requires --success or --failure');
        const result = await recordOutcome(db, id, {
          outcome,
          note: typeof flags.note === 'string' ? flags.note : null,
          identity: currentIdentity(),
        });
        if (flags.json) printJson(result);
        else process.stdout.write(`${result.outcome} ${result.memory.id}  ${result.memory.title}\n`);
        return;
      }

      case 'export': {
        const visible = visibilityWhere(currentIdentity());
        const rows = (await db.prepare(`SELECT * FROM memories
          WHERE status != 'deleted'${visible.sql ? ` AND ${visible.sql}` : ''}
          ORDER BY created_at`).all(...visible.params)).map(rowToMemory);
        const jsonl = rows.map((row) => JSON.stringify(row)).join('\n');
        const file = positional[0] || flags.file;
        if (file) {
          fs.writeFileSync(file, jsonl + (jsonl ? '\n' : ''));
          process.stdout.write(`exported ${rows.length} memories to ${file}\n`);
        } else {
          process.stdout.write(jsonl + (jsonl ? '\n' : ''));
        }
        return;
      }

      case 'import': {
        const file = positional[0] || flags.file;
        if (!file) throw new Error('usage: echoes import <file> [--format jsonl|json]');
        const format = String(flags.format || 'jsonl').toLowerCase();
        if (format !== 'jsonl' && format !== 'json') {
          throw new Error(`unknown import format: ${format} (expected jsonl or json)`);
        }
        const raw = fs.readFileSync(file, 'utf8');
        const records = format === 'json'
          ? JSON.parse(raw)
          : raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
        if (!Array.isArray(records)) throw new Error('JSON import must be an array of records');
        let imported = 0;
        let skipped = 0;
        for (const entry of records) {
          const record = typeof entry === 'string'
            ? { body: entry }
            : {
              ...(entry && typeof entry === 'object' ? entry : {}),
              body: entry?.body ?? entry?.content ?? entry?.memory ?? entry?.text,
            };
          if (!record.body) {
            skipped += 1;
            continue;
          }
          if (!record.title) record.title = record.body;
          const result = await importMemory(db, record);
          if (result.imported) imported += 1;
          else skipped += 1;
        }
        process.stdout.write(`imported ${imported}, skipped ${skipped}\n`);
        return;
      }

      case 'vacuum': {
        const result = await db.maintain();
        process.stdout.write(result.vacuumed ? 'vacuum complete\n' : 'nothing to vacuum\n');
        return;
      }

      case 'log': {
        const where = [];
        const params = [];
        const memoryId = positional[0] || flags.id;
        if (memoryId) {
          where.push('memory_id = ?');
          params.push(memoryId);
        }
        const limit = numeric(flags.limit) ?? 50;
        const rows = await db.prepare(`SELECT * FROM events
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY seq DESC LIMIT ?`).all(...params, limit);
        if (flags.json) {
          printJson({ count: rows.length, events: rows });
        } else {
          for (const row of rows) {
            process.stdout.write(`${row.seq} ${row.ts} ${row.action.padEnd(12)} ${row.memory_id || '-'} ${row.actor || ''}\n`);
          }
          if (rows.length === 0) process.stdout.write('no events\n');
        }
        return;
      }

      case 'history': {
        const events = await memoryHistory(db, {
          id: positional[0] || flags.id || null,
          limit: numeric(flags.limit) ?? 50,
          since: flags.since || null,
        });
        if (flags.json) printJson({ count: events.length, events });
        else {
          const clip = (value) => {
            const text = JSON.stringify(value);
            return text.length > 200 ? `${text.slice(0, 197)}…` : text;
          };
          for (const event of events) {
            write(`${event.seq} ${event.ts} ${event.action.padEnd(12)} ${event.memoryId || '-'} ${event.actor || ''}`);
            for (const change of event.changes) {
              write(`  ${change.field}: ${clip(change.before)} -> ${clip(change.after)}`);
            }
          }
          if (events.length === 0) write('no events');
        }
        return;
      }

      case 'injections': {
        const where = [];
        const params = [];
        if (flags.session) {
          where.push('session_id = ?');
          params.push(flags.session);
        }
        const limit = numeric(flags.limit) ?? 20;
        const rows = (await db.prepare(`SELECT * FROM injections
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY seq DESC LIMIT ?`).all(...params, limit))
          .map((row) => ({
            seq: row.seq,
            sessionId: row.session_id,
            reason: row.reason,
            ids: JSON.parse(row.memory_ids),
            bytes: row.bytes,
            promptHash: row.prompt_hash,
            ts: row.ts,
          }));
        if (flags.json) printJson({ count: rows.length, injections: rows });
        else {
          for (const row of rows) process.stdout.write(`${row.seq} ${row.ts} ${row.reason} ${row.bytes}b ${row.ids.join(',')}\n`);
          if (rows.length === 0) process.stdout.write('no injections\n');
        }
        return;
      }

      case 'consolidate': {
        const threshold = numeric(flags.threshold) ?? 0.85;
        const useLlm = Boolean(flags.llm) || flags.mode === 'llm';
        if (flags.stale || flags.mode === 'stale') {
          const ctx = context();
          const report = await conflictReport(db, {
            projectId: ctx.projectId,
            sessionId: ctx.sessionId,
            limit: numeric(flags.limit) ?? 50,
            threshold: numeric(flags.threshold) ?? 0.55,
            identity: currentIdentity(),
          });
          const candidates = [];
          for (const pair of report.possible) {
            const rows = await getMemories(db, [pair.a.id, pair.b.id]);
            if (rows.length < 2 || rows.some((row) => row.status !== 'active')) continue;
            if (rows.some((row) => row.protected || row.pinned)) continue;
            const [first, second] = rows;
            if (!differsOnlyByNegation(first.body, second.body)) continue;
            const firstAt = Date.parse(first.updatedAt) || 0;
            const secondAt = Date.parse(second.updatedAt) || 0;
            const older = firstAt <= secondAt ? first : second;
            const newer = older.id === first.id ? second : first;
            candidates.push({
              similarity: pair.similarity,
              old: { id: older.id, title: older.title, updatedAt: older.updatedAt },
              new: { id: newer.id, title: newer.title, updatedAt: newer.updatedAt },
            });
          }
          if (!flags.apply) {
            if (flags.json) printJson({ dryRun: true, pairs: candidates });
            else {
              for (const pair of candidates) {
                write(`${pair.similarity}  old ${pair.old.updatedAt.slice(0, 10)}  ${pair.old.id} ${pair.old.title}`);
                write(`          -> new ${pair.new.updatedAt.slice(0, 10)}  ${pair.new.id} ${pair.new.title}`);
              }
              write(candidates.length === 0 ? 'no stale pairs' : `${candidates.length} pair(s), nothing changed (run with --apply)`);
            }
            return;
          }
          const applied = [];
          for (const pair of candidates) {
            await supersedeMemory(db, pair.old.id, pair.new.id, { actor: 'consolidate-stale' });
            applied.push(pair);
          }
          if (flags.json) printJson({ applied });
          else {
            for (const pair of applied) write(`superseded ${pair.old.id} (${pair.old.title}) by ${pair.new.id} (${pair.new.title})`);
            if (applied.length === 0) write('nothing to supersede');
          }
          return;
        }
        const pairs = await findNearDuplicates(db, {
          threshold,
          scanLimit: numeric(flags['scan-limit']) ?? 500,
          max: numeric(flags.limit) ?? 50,
        });

        if (useLlm) {
          const config = loadConfig();
          const proposals = [];
          const failures = [];
          const now = new Date().toISOString();
          for (const pair of pairs) {
            const rows = await getMemories(db, [pair.a.id, pair.b.id]);
            if (rows.length < 2 || rows.some((row) => row.status !== 'active')) continue;
            const keeper = chooseKeeper(rows[0], rows[1]);
            const drop = keeper.id === rows[0].id ? rows[1] : rows[0];
            if (drop.protected) continue;
            try {
              const proposal = await proposeMerge(keeper, drop, { config });
              proposals.push({
                keep: keeper.id,
                superseded: drop.id,
                similarity: pair.similarity,
                title: proposal.title,
                body: proposal.body,
              });
              if (flags.apply) {
                await updateMemory(db, keeper.id, { title: proposal.title, body: proposal.body }, { actor: 'consolidate-llm' });
                await updateMemory(db, drop.id, { status: 'superseded', validTo: now }, { actor: 'consolidate-llm' });
              }
            } catch (error) {
              failures.push({ keep: keeper.id, superseded: drop.id, error: error.message });
            }
          }
          if (flags.json) printJson({ dryRun: !flags.apply, proposals, failures });
          else {
            for (const proposal of proposals) {
              process.stdout.write(`${proposal.similarity}  keep ${proposal.keep}, merge ${proposal.superseded}\n  ${proposal.title}\n  ${proposal.body}\n`);
            }
            for (const failure of failures) {
              process.stdout.write(`failed ${failure.keep}/${failure.superseded}: ${failure.error}\n`);
            }
            if (proposals.length === 0) process.stdout.write('no near duplicates\n');
          }
          return;
        }

        if (!flags.apply) {
          if (flags.json) printJson({ dryRun: true, pairs });
          else {
            for (const pair of pairs) {
              process.stdout.write(`${pair.similarity}  ${pair.a.id} ${pair.a.title}\n            ${pair.b.id} ${pair.b.title}\n`);
            }
            if (pairs.length === 0) process.stdout.write('no near duplicates\n');
          }
          return;
        }
        const now = new Date().toISOString();
        const applied = [];
        for (const pair of pairs) {
          const rows = await getMemories(db, [pair.a.id, pair.b.id]);
          if (rows.length < 2 || rows.some((row) => row.status !== 'active')) continue;
          const keeper = chooseKeeper(rows[0], rows[1]);
          const drop = keeper.id === rows[0].id ? rows[1] : rows[0];
          if (drop.protected) continue;
          await updateMemory(db, drop.id, { status: 'superseded', validTo: now }, { actor: 'consolidate' });
          applied.push({ keep: keeper.id, superseded: drop.id, similarity: pair.similarity });
        }
        if (flags.json) printJson({ applied });
        else {
          for (const action of applied) process.stdout.write(`kept ${action.keep}, superseded ${action.superseded}\n`);
          if (applied.length === 0) process.stdout.write('nothing to consolidate\n');
        }
        return;
      }

      case 'backup': {
        const result = await backupDatabase(db, { keep: numeric(flags.keep) ?? 7 });
        if (flags.json) printJson(result);
        else if (result.skipped) process.stdout.write(`backup skipped: ${result.reason}\n`);
        else process.stdout.write(result.created ? `backup ${result.file}\n` : `backup already exists: ${result.file}\n`);
        return;
      }

      case 'maintain': {
        if (flags.gists) {
          const result = await backfillGists(db, {
            limit: numeric(flags.limit) ?? 500,
            dryRun: Boolean(flags['dry-run']),
          });
          if (flags.json) printJson(result);
          else if (result.dryRun) process.stdout.write(`would add ${result.eligible} gists (${result.scanned} scanned)\n`);
          else process.stdout.write(`added ${result.updated} gists (${result.scanned} scanned)\n`);
          return;
        }
        const result = await runMaintenance(db, { config: loadConfig(), full: true });
        if (flags.json) printJson(result);
        else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return;
      }

      default:
        throw new Error(`unknown command: ${command} (run echoes help)`);
    }
  } finally {
    await db.close();
  }
}

try {
  await run();
} catch (error) {
  console.error(`echoes: ${error.message}`);
  process.exitCode = 1;
}
