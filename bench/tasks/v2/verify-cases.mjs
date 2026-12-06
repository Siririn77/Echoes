#!/usr/bin/env node
// Proves every case is a real task: the fixture fails, the gold fix passes.
// Both runs happen in a temp copy so the corpus on disk is never touched.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = path.join(HERE, 'cases');

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

function runTests(dir, timeout = 120000) {
  const result = spawnSync(process.execPath, ['--test'], {
    cwd: dir,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, NODE_ENV: 'test' },
  });
  return { ok: result.status === 0, out: `${result.stdout || ''}${result.stderr || ''}` };
}

const names = fs.readdirSync(CASES).filter((name) => fs.statSync(path.join(CASES, name)).isDirectory()).sort();
const failures = [];
const rows = [];

for (const name of names) {
  const caseDir = path.join(CASES, name);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'case-red-'));
  copyTree(path.join(caseDir, 'fixture'), work);
  fs.rmSync(path.join(work, 'test'), { recursive: true, force: true });
  fs.mkdirSync(path.join(work, 'test'), { recursive: true });
  copyTree(path.join(caseDir, 'test'), path.join(work, 'test'));
  const red = runTests(work);

  const gold = path.join(caseDir, 'gold');
  if (fs.existsSync(gold)) copyTree(gold, work);
  const hidden = path.join(caseDir, 'hidden');
  if (fs.existsSync(hidden)) {
    for (const file of fs.readdirSync(hidden)) fs.copyFileSync(path.join(hidden, file), path.join(work, 'test', file));
  }
  const green = runTests(work);

  fs.rmSync(work, { recursive: true, force: true });
  rows.push({ name, red: !red.ok, green: green.ok });
  if (red.ok) failures.push(`${name}: fixture already passes — not a task`);
  if (!green.ok) failures.push(`${name}: gold does not fix it —\n${green.out.split('\n').slice(0, 12).join('\n')}`);
}

console.log(`cases: ${rows.length}`);
console.log(`red: ${rows.filter((row) => row.red).length}  green: ${rows.filter((row) => row.green).length}`);
if (failures.length) {
  console.log(`defects: ${failures.length}`);
  for (const failure of failures) console.log(' -', failure);
  process.exit(1);
}
console.log('RESULT: CLEAN — every case fails before the fix and passes after it');
