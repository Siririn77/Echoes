import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) files.push(full);
  }
  return files;
}

const files = walk(testDir).sort();
const concurrency = Number(process.argv[2]);
const args = ['--test'];
if (Number.isFinite(concurrency) && concurrency > 0) args.push(`--test-concurrency=${concurrency}`);
args.push(...files);

const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: root });
process.exit(result.status ?? 1);
