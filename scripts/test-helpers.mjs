import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

delete process.env.ECHOES_HOME;

export const repoRoot = path.resolve(import.meta.dirname, '..');

export function tempDir(prefix = 'echoes-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function runNode(script, { args = [], input = '', env = {}, cwd = repoRoot, timeout = 30000 } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: 'utf8',
    cwd,
    timeout,
    env: { ...process.env, ...env },
  });
}

export function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
