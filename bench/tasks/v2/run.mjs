#!/usr/bin/env node
// Task-level A/B harness.
//
// One run = one case x one arm. The agent works on a copy of the fixture, the
// judge applies its diff to a pristine copy, restores the acceptance tests from
// disk, and runs them. The agent never grades itself.
//
//   node run.mjs --case 01-misleading-stack-1 --arm none|echoes
//
// Arms differ by exactly one thing: the memory block prepended to the prompt.
// `none` gets nothing; `echoes` gets the block built by the real session-start
// renderer from the case's pack.json, seeded into a throwaway database.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const CASES = path.join(HERE, 'cases');
const RESULTS = path.join(HERE, 'results');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const caseName = arg('case');
const arm = arg('arm', 'none');
const timeout = Number(arg('timeout', 900)) * 1000;
if (!caseName) {
  console.error('usage: node run.mjs --case <name> --arm none|echoes');
  process.exit(2);
}

const caseDir = path.join(CASES, caseName);
const task = fs.readFileSync(path.join(caseDir, 'task.md'), 'utf8').trim();
const pack = JSON.parse(fs.readFileSync(path.join(caseDir, 'pack.json'), 'utf8'));

const work = fs.mkdtempSync(path.join(os.tmpdir(), `echoes-${caseName}-${arm}-`));
fs.cpSync(path.join(caseDir, 'fixture'), work, { recursive: true });
fs.rmSync(path.join(work, 'test'), { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'test'), { recursive: true });
fs.cpSync(path.join(caseDir, 'test'), path.join(work, 'test'), { recursive: true });

const git = (args, cwd = work) => spawnSync('git', args, { cwd, encoding: 'utf8' });
git(['init', '-q']);
git(['config', 'user.email', 'agent@local']);
git(['config', 'user.name', 'agent']);
git(['add', '-A']);
git(['commit', '-qm', 'fixture']);

async function memoryBlock() {
  if (arm !== 'echoes') return '';
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-home-'));
  process.env.ECHOES_HOME = home;
  const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
  const { addMemory } = await import(path.join(ROOT, 'lib/store.mjs'));
  const { buildSessionStartContext } = await import(path.join(ROOT, 'lib/inject.mjs'));
  const { loadConfig } = await import(path.join(ROOT, 'lib/config.mjs'));
  const db = await openDatabase(':memory:');
  for (const fact of pack.facts) {
    await addMemory(db, {
      projectId: 'task',
      scope: 'project',
      title: fact.body.slice(0, 60),
      body: `${fact.body} (anchor: ${fact.anchor})`,
      importance: 0.9,
      kind: 'constraint',
    });
  }
  const built = await buildSessionStartContext(db, {
    projectId: 'task',
    projectName: 'task',
    config: loadConfig(),
  });
  await db.close();
  fs.rmSync(home, { recursive: true, force: true });
  return built.context || '';
}

const block = await memoryBlock();
const prompt = [
  block,
  `You are working in the current directory (${work}).`,
  task,
  'Rules: fix the source, never edit anything under test/. Run `node --test` to check. Do not install packages, do not use the network. When the suite is green, stop and summarise the change in one or two sentences.',
].filter(Boolean).join('\n\n');

const sidecar = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-sidecar-'));
fs.writeFileSync(path.join(sidecar, 'prompt.txt'), prompt);
const usageFile = path.join(sidecar, 'usage.json');
const started = Date.now();
const run = spawnSync('hermes', ['-z', prompt, '--in', work, '--yolo', '--usage-file', usageFile], {
  cwd: work,
  encoding: 'utf8',
  timeout,
  env: { ...process.env, HOME: process.env.HOME },
});
const wallMs = Date.now() - started;

let usage = {};
try { usage = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch {}

git(['add', '-A']);
const diff = git(['diff', '--cached', '--binary']).stdout || '';
const touched = git(['diff', '--cached', '--name-only']).stdout.split('\n').filter(Boolean);

// judge ------------------------------------------------------------------
const judgeDir = fs.mkdtempSync(path.join(os.tmpdir(), `judge-${caseName}-`));
fs.cpSync(path.join(caseDir, 'fixture'), judgeDir, { recursive: true });
fs.rmSync(path.join(judgeDir, 'test'), { recursive: true, force: true });
fs.mkdirSync(path.join(judgeDir, 'test'), { recursive: true });
fs.cpSync(path.join(caseDir, 'test'), path.join(judgeDir, 'test'), { recursive: true });
let patchApplied = false;
let patchError = null;
const patchFile = path.join(judgeDir, '..', `${path.basename(judgeDir)}.patch`);
fs.writeFileSync(patchFile, diff);
if (diff.trim()) {
  const apply = spawnSync('git', ['apply', '--whitespace=nowarn', patchFile], { cwd: judgeDir, encoding: 'utf8' });
  patchApplied = apply.status === 0;
  if (!patchApplied) patchError = (apply.stderr || apply.stdout || '').trim().slice(0, 400);
}
// the acceptance test is always the pristine one, whatever the agent did
fs.rmSync(path.join(judgeDir, 'test'), { recursive: true, force: true });
fs.mkdirSync(path.join(judgeDir, 'test'), { recursive: true });
fs.cpSync(path.join(caseDir, 'test'), path.join(judgeDir, 'test'), { recursive: true });

const hidden = path.join(caseDir, 'hidden');
if (fs.existsSync(hidden)) {
  for (const file of fs.readdirSync(hidden)) {
    fs.copyFileSync(path.join(hidden, file), path.join(judgeDir, 'test', file));
  }
}
const judge = spawnSync(process.execPath, ['--test'], { cwd: judgeDir, encoding: 'utf8', timeout: 120000 });
const passed = judge.status === 0;

const record = {
  case: caseName,
  arm,
  family: caseName.split('-').slice(1, -1).join('-'),
  passed,
  patchApplied,
  patchError,
  touched,
  touchedTests: touched.filter((file) => file.startsWith('test/')),
  diffBytes: diff.length,
  wallMs,
  apiCalls: usage.api_calls ?? null,
  inputTokens: usage.input_tokens ?? null,
  outputTokens: usage.output_tokens ?? null,
  totalTokens: usage.total_tokens ?? null,
  exitStatus: run.status,
  timedOut: run.error?.code === 'ETIMEDOUT',
  agentTail: (run.stdout || '').trim().slice(-600),
  startedAt: new Date(started).toISOString(),
  patch: diff.slice(0, 20000),
};

fs.mkdirSync(RESULTS, { recursive: true });
const outFile = path.join(RESULTS, `${caseName}--${arm}.json`);
fs.writeFileSync(outFile, JSON.stringify(record, null, 2) + '\n');
fs.rmSync(judgeDir, { recursive: true, force: true });
fs.rmSync(patchFile, { force: true });
if (process.env.ECHOES_KEEP) console.log('kept', work, judgeDir); else fs.rmSync(work, { recursive: true, force: true });
fs.rmSync(sidecar, { recursive: true, force: true });

console.log(JSON.stringify({ case: caseName, arm, passed, patchApplied, wallMs, apiCalls: record.apiCalls, touched: touched.length }));
process.exit(0);
