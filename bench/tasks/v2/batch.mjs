#!/usr/bin/env node
// Runs the task matrix with a concurrency cap.
//
//   node batch.mjs --arms none,echoes --cases 01-*,02-* --concurrency 3
//
// The cap exists for a house rule, not for speed: no more than three model
// requests may be in flight at once. Every finished run writes its own JSON, so
// an interrupted batch loses only the runs that were in flight.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = path.join(HERE, 'cases');
const RESULTS = path.join(HERE, 'results');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const arms = arg('arms', 'none,echoes').split(',').filter(Boolean);
const pattern = arg('cases', '*');
const concurrency = Math.max(1, Number(arg('concurrency', 3)));
const skipDone = process.argv.includes('--skip-done');

// `--cases 01,02,03` selects by prefix; `--cases *` selects everything.
const prefixes = pattern.split(',').map((part) => part.trim()).filter(Boolean);
const selected = (name) => prefixes.includes('*') || prefixes.some((prefix) => name.startsWith(prefix));
const cases = fs.readdirSync(CASES)
  .filter((name) => fs.statSync(path.join(CASES, name)).isDirectory())
  .filter(selected)
  .sort();

const jobs = [];
for (const caseName of cases) {
  for (const arm of arms) {
    const out = path.join(RESULTS, `${caseName}--${arm}.json`);
    if (skipDone && fs.existsSync(out)) continue;
    jobs.push({ caseName, arm });
  }
}

fs.mkdirSync(RESULTS, { recursive: true });
console.log(`cases: ${cases.length}, arms: ${arms.join('+')}, jobs: ${jobs.length}, concurrency: ${concurrency}`);

function runJob(job) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, 'run.mjs'), '--case', job.caseName, '--arm', job.arm], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop() || `exit ${code}`;
      console.log(`[${job.caseName} ${job.arm}] ${line}`);
      resolve();
    });
  });
}

let index = 0;
async function worker() {
  while (index < jobs.length) {
    const job = jobs[index];
    index += 1;
    await runJob(job);
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
console.log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
