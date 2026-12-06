import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDatabase } from '../../lib/db.mjs';
import { addMemory } from '../../lib/store.mjs';
import { buildSessionStartContext } from '../../lib/inject.mjs';
import { DEFAULT_CONFIG } from '../../lib/config.mjs';
import { TASKS } from './scenarios.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixture');
const RESULTS = path.join(HERE, '..', 'results');
const DEFAULT_MODEL = 'ollama-cloud/deepseek-v4.1-flash:1017';

function argValue(args, name, fallback) {
  const prefixed = args.find((arg) => arg.startsWith(`--${name}=`));
  if (prefixed) return prefixed.split('=').slice(1).join('=');
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : fallback;
}

function hashFile(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

function snapshot(dir) {
  const files = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(dir, full), hashFile(full));
    }
  };
  walk(dir);
  return files;
}

function diffSnapshots(before, after) {
  let added = 0;
  let modified = 0;
  let removed = 0;
  for (const [file, hash] of after) {
    if (!before.has(file)) added += 1;
    else if (before.get(file) !== hash) modified += 1;
  }
  for (const file of before.keys()) if (!after.has(file)) removed += 1;
  return { added, modified, removed };
}

async function seedContext(task) {
  const db = await openDatabase(':memory:');
  try {
    for (const memory of task.memory || []) {
      await addMemory(db, {
        title: memory.title,
        body: memory.body,
        kind: memory.kind || 'fact',
        scope: 'global',
        importance: 0.85,
        dedupe: false,
      });
    }
    const built = await buildSessionStartContext(db, {
      sessionId: `task-${task.id}`,
      projectId: null,
      config: { ...DEFAULT_CONFIG, secondaryLimit: 50 },
    });
    return built.context || '';
  } finally {
    await db.close();
  }
}

function parseEvents(stdout) {
  let toolCalls = 0;
  let tokens = null;
  let cost = 0;
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const walk = (value) => {
      if (!value || typeof value !== 'object') return;
      if (typeof value.type === 'string' && /tool/i.test(value.type)) toolCalls += 1;
      if (value.tokens && typeof value.tokens === 'object') {
        tokens = tokens || { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
        tokens.input += Number(value.tokens.input || 0);
        tokens.output += Number(value.tokens.output || 0);
        tokens.reasoning += Number(value.tokens.reasoning || 0);
        tokens.cacheRead += Number(value.tokens.cache?.read || 0);
        tokens.cacheWrite += Number(value.tokens.cache?.write || 0);
      }
      if (typeof value.cost === 'number') cost += value.cost;
      for (const child of Object.values(value)) if (child && typeof child === 'object') walk(child);
    };
    walk(event);
  }
  return { toolCalls, tokens, cost: cost > 0 ? Number(cost.toFixed(6)) : null };
}

function sourceText(workDir, relative) {
  const target = path.join(workDir, relative);
  if (!fs.existsSync(target)) return null;
  if (!fs.statSync(target).isDirectory()) return fs.readFileSync(target, 'utf8');
  const parts = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.js') || entry.name.endsWith('.sql')) {
        parts.push(fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(target);
  return parts.join('\n');
}

function checkFile(workDir, check) {
  const relative = check.dir || check.file;
  const text = sourceText(workDir, relative);
  if (text === null) return { ok: false, reason: `missing ${relative}` };
  for (const pattern of check.contains || []) {
    if (!pattern.test(text)) return { ok: false, reason: `${relative} misses ${pattern}` };
  }
  for (const pattern of check.notContains || []) {
    if (pattern.test(text)) return { ok: false, reason: `${relative} contains ${pattern}` };
  }
  return { ok: true };
}

function runSuite(workDir, timeoutMs) {
  const result = spawnSync(process.execPath, ['--test'], {
    cwd: workDir,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, NODE_ENV: 'test' },
  });
  return {
    passed: result.status === 0,
    status: result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`.slice(-4000),
  };
}

function median(values) {
  const present = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (present.length === 0) return null;
  const sorted = [...present].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(rows) {
  const success = rows.filter((row) => row.success).length;
  return {
    runs: rows.length,
    successRate: rows.length ? Number((success / rows.length).toFixed(3)) : null,
    medianToolCalls: median(rows.map((row) => row.toolCalls)),
    medianTokens: median(rows.map((row) => (row.tokens ? row.tokens.input + row.tokens.output + row.tokens.reasoning : null))),
    medianDurationMs: median(rows.map((row) => row.durationMs)),
  };
}

async function runOne(task, arm, rep, options) {
  const workDir = fs.mkdtempSync(path.join(options.tmpRoot, `${task.id}-${arm}-`));
  fs.cpSync(FIXTURE, workDir, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: workDir });
  const before = snapshot(workDir);

  let context = '';
  if (arm === 'memory') context = await seedContext(task);
  const prompt = context
    ? `You are continuing work on this repository. Memory from previous sessions:\n\n${context}\n\n---\n\n${task.prompt}`
    : task.prompt;

  const started = performance.now();
  const run = spawnSync(options.opencode, [
    'run',
    '--format', 'json',
    '--auto',
    '--archived',
    '-m', options.model,
    prompt,
  ], {
    cwd: workDir,
    encoding: 'utf8',
    timeout: options.timeout,
    env: { ...process.env, NODE_ENV: 'test', PWD: workDir, INIT_CWD: workDir },
    maxBuffer: 64 * 1024 * 1024,
  });
  const durationMs = Math.round(performance.now() - started);
  const parsed = parseEvents(run.stdout || '');

  if (task.test) {
    fs.mkdirSync(path.join(workDir, 'test'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'test', `zz_check_${task.id.replaceAll('-', '_')}.test.mjs`), task.test);
  }
  const after = snapshot(workDir);
  const suite = runSuite(workDir, options.testTimeout);
  const checks = (task.checks || []).map((check) => ({ ...check, ...checkFile(workDir, check) }));
  const checksPassed = checks.every((check) => check.ok);
  const success = run.status === 0 && suite.passed && checksPassed;

  const row = {
    task: task.id,
    arm,
    rep,
    success,
    exitStatus: run.status,
    timedOut: run.error?.code === 'ETIMEDOUT',
    testsPassed: suite.passed,
    checksPassed,
    checks: checks.map(({ file, ok, reason }) => ({ file, ok, reason })),
    contextChars: context.length,
    toolCalls: parsed.toolCalls,
    tokens: parsed.tokens,
    cost: parsed.cost,
    durationMs,
    changed: diffSnapshots(before, after),
    stdoutTail: (run.stdout || '').slice(-1500),
    stderrTail: (run.stderr || '').slice(-1500),
    testTail: suite.output.slice(-1500),
  };

  if (options.keep) row.workDir = workDir;
  else fs.rmSync(workDir, { recursive: true, force: true });
  return row;
}

async function main() {
  const args = process.argv.slice(2);
  const options = {
    tasks: Number(argValue(args, 'tasks', TASKS.length)),
    reps: Number(argValue(args, 'reps', 1)),
    arms: String(argValue(args, 'arms', 'control,memory')).split(',').map((value) => value.trim()).filter(Boolean),
    model: argValue(args, 'model', DEFAULT_MODEL),
    timeout: Number(argValue(args, 'timeout', 300000)),
    testTimeout: Number(argValue(args, 'test-timeout', 120000)),
    opencode: argValue(args, 'opencode', 'opencode'),
    keep: args.includes('--keep'),
    concurrency: Math.max(1, Number(argValue(args, 'concurrency', 1)) || 1),
    tmpRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-tasks-')),
  };

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-tasks-home-'));
  process.env.KIMI_CODE_HOME = home;

  const only = String(argValue(args, 'only', '')).split(',').map((value) => value.trim()).filter(Boolean);
  const tasks = TASKS.filter((task) => only.length === 0 || only.includes(task.id)).slice(0, options.tasks);
  const jobs = [];
  for (const task of tasks) {
    for (const arm of options.arms) {
      for (let rep = 1; rep <= options.reps; rep += 1) jobs.push({ task, arm, rep });
    }
  }

  const rows = [];
  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= jobs.length) return;
      const { task, arm, rep } = jobs[index];
      process.stderr.write(`task ${task.id} arm ${arm} rep ${rep}\n`);
      const row = await runOne(task, arm, rep, options);
      rows.push(row);
      process.stderr.write(`  success=${row.success} tests=${row.testsPassed} checks=${row.checksPassed} ${row.durationMs}ms\n`);
    }
  }
  await Promise.all(Array.from({ length: options.concurrency }, () => worker()));
  rows.sort((left, right) => {
    const taskOrder = tasks.findIndex((task) => task.id === left.task) - tasks.findIndex((task) => task.id === right.task);
    if (taskOrder !== 0) return taskOrder;
    if (left.arm !== right.arm) return left.arm < right.arm ? -1 : 1;
    return left.rep - right.rep;
  });

  const summary = {};
  for (const arm of options.arms) summary[arm] = summarize(rows.filter((row) => row.arm === arm));

  const report = {
    generatedAt: new Date().toISOString(),
    model: options.model,
    tasks: tasks.map((task) => task.id),
    reps: options.reps,
    rows,
    summary,
  };

  if (args.includes('--write')) {
    fs.mkdirSync(RESULTS, { recursive: true });
    fs.writeFileSync(path.join(RESULTS, 'tasks.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
  if (args.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    process.stdout.write('| Task | Control | Memory |\n| --- | --- | --- |\n');
    for (const task of tasks) {
      const control = rows.filter((row) => row.task === task.id && row.arm === 'control');
      const memory = rows.filter((row) => row.task === task.id && row.arm === 'memory');
      const rate = (list) => (list.length ? `${list.filter((row) => row.success).length}/${list.length}` : '-');
      process.stdout.write(`| ${task.id} | ${rate(control)} | ${rate(memory)} |\n`);
    }
    process.stdout.write('\n');
    for (const arm of options.arms) {
      const stats = summary[arm];
      process.stdout.write(
        `${arm}: success ${stats.successRate}, median tool calls ${stats.medianToolCalls}, `
        + `median tokens ${stats.medianTokens}, median ${stats.medianDurationMs}ms\n`,
      );
    }
  }
  fs.rmSync(options.tmpRoot, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
