import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const result = spawnSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  cwd: root,
  encoding: 'utf8',
  timeout: 120000,
  shell: process.platform === 'win32',
});

if (result.status !== 0) {
  process.stderr.write(result.stderr || 'npm pack failed\n');
  process.exit(1);
}

let packed;
try {
  [packed] = JSON.parse(result.stdout);
} catch {
  process.stderr.write(`cannot parse npm pack output:\n${result.stdout}\n`);
  process.exit(1);
}

const files = (packed.files || []).map((file) => file.path.replaceAll('\\', '/'));
const required = [
  'package.json',
  'kimi.plugin.json',
  'SYSTEM.md',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'bin/echoes.mjs',
  'bin/hook.mjs',
  'lib/hosts.mjs',
  'lib/embeddings.mjs',
  'hooks/session-start.mjs',
  'server/mcp.mjs',
  'commands/embrace.md',
  'locales/en-US.json',
  'assets/banner.webp',
  'assets/logo-round.png',
  'assets/demo.gif',
  'assets/demo-poster.webp',
];
const forbidden = ['test/', 'node_modules/', '.tower/', '.git/', '.kimi-code/'];

const problems = [];
for (const file of required) {
  if (!files.includes(file)) problems.push(`missing ${file}`);
}
for (const file of files) {
  if (forbidden.some((prefix) => file.startsWith(prefix))) problems.push(`unexpected ${file}`);
}

if (problems.length > 0) {
  for (const problem of problems) process.stdout.write(`FAIL  ${problem}\n`);
  process.exit(1);
}

process.stdout.write(`PASS  ${files.length} files, ${required.length} required entries present\n`);
