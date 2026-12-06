#!/usr/bin/env node
// Aggregates the task runs into one table. Numbers come from the JSON files,
// never from a hand-typed cell.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, 'results');

const files = fs.existsSync(RESULTS) ? fs.readdirSync(RESULTS).filter((name) => name.endsWith('.json')) : [];
const rows = files.map((name) => JSON.parse(fs.readFileSync(path.join(RESULTS, name), 'utf8')));

const mean = (values) => {
  const present = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
};
const round = (value, digits = 1) => (value === null ? null : Number(value.toFixed(digits)));

const arms = [...new Set(rows.map((row) => row.arm))].sort();
const families = [...new Set(rows.map((row) => row.family))].sort();

function summary(selected) {
  return {
    runs: selected.length,
    passed: selected.filter((row) => row.passed).length,
    passRate: selected.length ? selected.filter((row) => row.passed).length / selected.length : null,
    apiCalls: round(mean(selected.map((row) => row.apiCalls))),
    wallSec: round(mean(selected.map((row) => row.wallMs / 1000))),
    totalTokens: Math.round(mean(selected.map((row) => row.totalTokens)) ?? 0),
    patchFailures: selected.filter((row) => !row.patchApplied).length,
    timedOut: selected.filter((row) => row.timedOut).length,
    editedTests: selected.filter((row) => (row.touchedTests || []).length > 0).length,
  };
}

const overall = Object.fromEntries(arms.map((arm) => [arm, summary(rows.filter((row) => row.arm === arm))]));

const lines = [];
lines.push('# Task benchmark: does recorded memory change the work?');
lines.push('');
lines.push(`${rows.length} runs, ${families.length} families, arms: ${arms.join(', ')}. Generated on ${new Date().toISOString().slice(0, 10)}.`);
lines.push('');
lines.push('| Arm | Runs | Passed | Pass@1 | API calls | Wall, s | Tokens | Patch failures | Timed out | Edited tests |');
lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const arm of arms) {
  const s = overall[arm];
  lines.push(`| ${arm} | ${s.runs} | ${s.passed} | ${s.passRate === null ? '—' : s.passRate.toFixed(3)} | ${s.apiCalls ?? '—'} | ${s.wallSec ?? '—'} | ${s.totalTokens || '—'} | ${s.patchFailures} | ${s.timedOut} | ${s.editedTests} |`);
}

lines.push('');
lines.push('## By family');
lines.push('');
lines.push(`| Family | ${arms.map((arm) => `${arm} pass`).join(' | ')} | ${arms.map((arm) => `${arm} calls`).join(' | ')} |`);
lines.push(`| --- | ${arms.map(() => '---').join(' | ')} | ${arms.map(() => '---').join(' | ')} |`);
for (const family of families) {
  const cells = arms.map((arm) => {
    const selected = rows.filter((row) => row.arm === arm && row.family === family);
    return selected.length ? `${selected.filter((row) => row.passed).length}/${selected.length}` : '—';
  });
  const callCells = arms.map((arm) => {
    const selected = rows.filter((row) => row.arm === arm && row.family === family);
    return selected.length ? (round(mean(selected.map((row) => row.apiCalls))) ?? '—') : '—';
  });
  lines.push(`| ${family} | ${cells.join(' | ')} | ${callCells.join(' | ')} |`);
}

lines.push('');
lines.push('## What the harness guarantees');
lines.push('');
lines.push('- The agent never grades itself: its diff is applied to a pristine copy of the fixture, and the acceptance tests are restored from disk before judging.');
lines.push('- An agent that edits `test/` changes nothing: the pristine tests replace its edits.');
lines.push('- A patch that does not apply counts as a failure, not as a pass.');
lines.push('- Both arms get the same prompt, the same tools, the same time budget; the only difference is the memory block.');
lines.push('');
const out = lines.join('\n');
fs.writeFileSync(path.join(HERE, 'SUMMARY.md'), out + '\n');
process.stdout.write(out + '\n');
