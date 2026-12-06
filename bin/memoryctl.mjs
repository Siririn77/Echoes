#!/usr/bin/env node
import fs from 'node:fs';
import { openDatabase } from '../lib/db.mjs';
import { loadConfig } from '../lib/config.mjs';
import { projectIdFromCwd } from '../lib/paths.mjs';
import {
  addMemory,
  updateMemory,
  deleteMemory,
  getMemories,
  listMemories,
  memoryStats,
  rowToMemory,
  importMemory,
} from '../lib/store.mjs';
import { searchMemories, findNearDuplicates } from '../lib/search.mjs';
import { runMaintenance, backupDatabase } from '../lib/maintenance.mjs';

const BOOLEAN_FLAGS = new Set(['json', 'hard', 'pinned', 'include-inactive']);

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

const [command, ...rest] = process.argv.slice(2);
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
  if (left.pinned !== right.pinned) return left.pinned ? left : right;
  if (left.importance !== right.importance) return left.importance > right.importance ? left : right;
  return Date.parse(left.updatedAt) >= Date.parse(right.updatedAt) ? left : right;
}

function run() {
  const db = openDatabase();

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
      };
      if (flags.scope) filter.scope = flags.scope;
      if (flags.key) filter.key = flags.key;
      const memories = listMemories(db, filter);
      if (flags.json) printJson({ count: memories.length, memories });
      else printMemories(memories);
      return;
    }

    case 'search': {
      const query = positional.join(' ') || flags.query;
      if (!query) throw new Error('usage: memoryctl search <query> [--limit N] [--json]');
      const ctx = context();
      const results = searchMemories(db, {
        query,
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
        kind: flags.kind,
        limit: numeric(flags.limit) ?? 10,
        includeInactive: Boolean(flags['include-inactive']),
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
      if (positional.length === 0) throw new Error('usage: memoryctl get <id...> [--json]');
      const memories = getMemories(db, positional);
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
      if (!content) throw new Error('usage: memoryctl add <content> [--title T] [--kind K] [--scope global|project|session] [--importance N] [--pinned]');
      const ctx = context();
      const { memory, deduplicated, replaced, warnings } = addMemory(db, {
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
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
      });
      if (flags.json) printJson({ memory, deduplicated, replaced, warnings });
      else process.stdout.write(`${deduplicated ? 'exists' : replaced ? 'replaced' : 'added'} ${memory.id}  ${memory.title}\n`);
      return;
    }

    case 'edit': {
      const id = positional[0];
      if (!id) throw new Error('usage: memoryctl edit <id> [--title T] [--content C] [--kind K] [--importance N] [--pinned|--no-pinned] [--status S]');
      const patch = {};
      if (flags.title !== undefined) patch.title = flags.title;
      if (flags.content !== undefined) patch.body = flags.content;
      if (flags.kind !== undefined) patch.kind = flags.kind;
      if (flags.importance !== undefined) patch.importance = numeric(flags.importance);
      if (flags.confidence !== undefined) patch.confidence = numeric(flags.confidence);
      if (flags.pinned !== undefined) patch.pinned = flags.pinned;
      if (flags.status !== undefined) patch.status = flags.status;
      if (flags.key !== undefined) patch.key = flags.key;
      if (flags['ttl-days'] !== undefined) patch.ttlDays = numeric(flags['ttl-days']);
      const { memory } = updateMemory(db, id, patch);
      if (flags.json) printJson({ memory });
      else process.stdout.write(`updated ${memory.id}  ${memory.title}\n`);
      return;
    }

    case 'delete': {
      const id = positional[0];
      if (!id) throw new Error('usage: memoryctl delete <id> [--hard]');
      const result = deleteMemory(db, id, { hard: Boolean(flags.hard) });
      if (flags.json) printJson(result);
      else process.stdout.write(`deleted ${result.id}${result.hard ? ' (hard)' : ''}\n`);
      return;
    }

    case 'stats': {
      const stats = memoryStats(db);
      if (flags.json) printJson(stats);
      else {
        process.stdout.write(`total: ${stats.total}\n`);
        for (const [status, count] of Object.entries(stats.byStatus)) {
          process.stdout.write(`  ${status}: ${count}\n`);
        }
        process.stdout.write(`pinned: ${stats.pinned}\nprojects: ${stats.projects}\nepisodes: ${stats.episodes} (raw ${stats.rawEpisodes})\ninjections: ${stats.injections}\ndb: ${stats.dbBytes} bytes\n`);
      }
      return;
    }

    case 'export': {
      const rows = db.prepare("SELECT * FROM memories WHERE status != 'deleted' ORDER BY created_at").all().map(rowToMemory);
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
      if (!file) throw new Error('usage: memoryctl import <file.jsonl>');
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      let imported = 0;
      let skipped = 0;
      for (const line of lines) {
        const result = importMemory(db, JSON.parse(line));
        if (result.imported) imported += 1;
        else skipped += 1;
      }
      process.stdout.write(`imported ${imported}, skipped ${skipped}\n`);
      return;
    }

    case 'vacuum': {
      db.exec('VACUUM;');
      process.stdout.write('vacuum complete\n');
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
      const rows = db.prepare(`SELECT * FROM events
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

    case 'injections': {
      const where = [];
      const params = [];
      if (flags.session) {
        where.push('session_id = ?');
        params.push(flags.session);
      }
      const limit = numeric(flags.limit) ?? 20;
      const rows = db.prepare(`SELECT * FROM injections
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY seq DESC LIMIT ?`).all(...params, limit)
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
      const pairs = findNearDuplicates(db, {
        threshold,
        scanLimit: numeric(flags['scan-limit']) ?? 500,
        max: numeric(flags.limit) ?? 50,
      });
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
        const rows = getMemories(db, [pair.a.id, pair.b.id]);
        if (rows.length < 2 || rows.some((row) => row.status !== 'active')) continue;
        const keeper = chooseKeeper(rows[0], rows[1]);
        const drop = keeper.id === rows[0].id ? rows[1] : rows[0];
        updateMemory(db, drop.id, { status: 'superseded', validTo: now }, { actor: 'consolidate' });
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
      const result = backupDatabase(db, { keep: numeric(flags.keep) ?? 7 });
      if (flags.json) printJson(result);
      else process.stdout.write(result.created ? `backup ${result.file}\n` : `backup already exists: ${result.file}\n`);
      return;
    }

    case 'maintain': {
      const result = runMaintenance(db, { config: loadConfig(), full: true });
      if (flags.json) printJson(result);
      else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    case 'help':
    case undefined:
      process.stdout.write(`kimi-memory memoryctl

Usage:
  memoryctl list [--scope global|project|session] [--kind K] [--status S] [--limit N] [--json]
  memoryctl search <query> [--limit N] [--kind K] [--json]
  memoryctl get <id...> [--json]
  memoryctl add <content> [--title T] [--kind K] [--scope S] [--importance N] [--pinned] [--json]
  memoryctl edit <id> [--title T] [--content C] [--kind K] [--importance N] [--pinned|--no-pinned] [--status S]
  memoryctl delete <id> [--hard]
  memoryctl stats [--json]
  memoryctl export [file] [--file F]
  memoryctl import <file.jsonl>
  memoryctl log [id] [--limit N] [--json]
  memoryctl injections [--session S] [--limit N] [--json]
  memoryctl consolidate [--apply] [--threshold N] [--json]
  memoryctl backup [--keep N] [--json]
  memoryctl maintain [--json]
  memoryctl vacuum
`);
      return;

    default:
      throw new Error(`unknown command: ${command} (run memoryctl help)`);
  }
}

try {
  run();
} catch (error) {
  console.error(`memoryctl: ${error.message}`);
  process.exitCode = 1;
}
