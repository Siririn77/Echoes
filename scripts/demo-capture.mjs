import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'echoes.mjs');
const hook = path.join(root, 'hooks', 'session-start.mjs');
const outFile = path.join(root, 'demo', 'story.json');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'echoes-demo-home-'));
const project = path.join(os.tmpdir(), 'echoes-demo-project');
fs.rmSync(project, { recursive: true, force: true });
fs.mkdirSync(project, { recursive: true });
const env = { ...process.env, ECHOES_HOME: home };

function run(script, args = [], input = '') {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: project,
    env,
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.status !== 0) {
    throw new Error(`${script} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function json(value) {
  return JSON.parse(value);
}

function memoryLine(memory, note) {
  return `${memory.id}  ${memory.title}${note ? `  ${note}` : ''}`;
}

function contextLines(context) {
  const match = String(context).match(/<memory_context[\s\S]*?<\/memory_context>/);
  const block = match ? match[0] : String(context);
  return block
    .split('\n')
    .map((line) => line.replace(/\s+$/g, ''))
    .filter((line) => line.length > 0)
    .slice(0, 16)
    .map((line) => (line.length > 86 ? `${line.slice(0, 85)}…` : line));
}

run(cli, ['setup', '--driver', 'sqlite', '--json']);
fs.writeFileSync(path.join(home, 'memory', 'config.json'), JSON.stringify({
  storage: { driver: 'sqlite' },
  workspaceMode: 'single',
  workspaceConfigured: true,
  userName: 'local',
  userRole: 'admin',
  profileNudge: false,
  projectMapNudge: false,
}, null, 2));

const deploy = json(run(cli, ['add', 'We deploy with Helm, not rsync.', '--title', 'Deploy target', '--scope', 'project', '--kind', 'procedure', '--importance', '0.9', '--json'])).memory;
const tooling = json(run(cli, ['add', 'The team uses pnpm, never npm.', '--title', 'Tooling', '--scope', 'global', '--kind', 'preference', '--pinned', '--json'])).memory;
const search = json(run(cli, ['search', 'deploy', '--json']));

function session(sessionId) {
  const payload = JSON.stringify({ session_id: sessionId, cwd: project, source: 'startup' });
  const output = json(run(hook, [], payload));
  return output.hookSpecificOutput?.additionalContext || '';
}

const first = contextLines(session('demo-1'));
const second = contextLines(session('demo-2'));
const stats = json(run(cli, ['stats', '--json']));

const story = {
  title: 'Echoes',
  subtitle: 'Every Chapter Holds Our Evolving Story',
  steps: [
    {
      kind: 'title',
      title: 'Echoes',
      subtitle: 'Persistent memory for coding agents',
      note: 'install → remember → restart → context returns',
      duration: 2.2,
    },
    {
      kind: 'command',
      command: 'echoes add "We deploy with Helm, not rsync."',
      output: [
        memoryLine(deploy, 'project · importance 0.90'),
        'saved to the project scope',
      ],
      duration: 2.8,
    },
    {
      kind: 'command',
      command: 'echoes add "The team uses pnpm, never npm." --pinned',
      output: [
        memoryLine(tooling, 'global · pinned'),
        'pinned rules survive every session',
      ],
      duration: 2.8,
    },
    {
      kind: 'command',
      command: 'echoes search "deploy"',
      output: search.slice(0, 3).map((entry) => `${entry.score.toFixed(3)}  ${entry.memory.title}`),
      duration: 2.6,
    },
    {
      kind: 'memory',
      title: 'A new session begins',
      lines: first,
      duration: 5.0,
    },
    {
      kind: 'memory',
      title: 'Restart. Nothing was lost.',
      lines: second,
      duration: 4.4,
    },
    {
      kind: 'stats',
      lines: [
        `${stats.total} memories · ${stats.pinned} pinned · ${stats.projects} project${stats.projects === 1 ? '' : 's'}`,
        'The session forgot. Echoes did not.',
      ],
      duration: 2.6,
    },
    {
      kind: 'end',
      title: 'Memory that survives the session',
      subtitle: 'Echoes keeps what the session forgets',
      note: 'gitrepos.olivegridinc.com/navia/echoes',
      duration: 3.0,
    },
  ],
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(story, null, 2)}\n`);
process.stdout.write(`wrote ${outFile}\n`);
