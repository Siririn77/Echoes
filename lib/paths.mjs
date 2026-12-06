import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export function resolveHome() {
  return process.env.ECHOES_HOME || process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
}

export function memoryDir() {
  return path.join(resolveHome(), 'memory');
}

export function dbPath() {
  return path.join(memoryDir(), 'memory.db');
}

export function configPath() {
  return path.join(memoryDir(), 'config.json');
}

export function activeProjectPath() {
  return path.join(memoryDir(), 'active-project.json');
}

export function backupsDir() {
  return path.join(memoryDir(), 'backups');
}

export function ensureMemoryDir() {
  const dir = memoryDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {}
  return dir;
}

function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function repoNameFromRemote(remote) {
  const cleaned = String(remote).replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = cleaned.split(/[/:]/);
  return parts[parts.length - 1] || null;
}

export function projectIdentity(cwd = process.cwd()) {
  const resolved = path.resolve(cwd);
  const root = git(resolved, ['rev-parse', '--show-toplevel']) || resolved;
  const remote = git(resolved, ['remote', 'get-url', 'origin']);
  const identity = remote ? `remote:${remote}` : `path:${root}`;
  const projectId = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12);
  return {
    cwd: resolved,
    root,
    remote: remote || null,
    name: remote ? repoNameFromRemote(remote) : path.basename(root),
    projectId,
    scope: `project:${projectId}`,
  };
}

export function projectIdFromCwd(cwd = process.cwd()) {
  return projectIdentity(cwd).projectId;
}

export function writeActiveProject({ cwd, projectId, sessionId, root, name, remote, scope }) {
  ensureMemoryDir();
  const file = activeProjectPath();
  const data = {
    cwd,
    projectId,
    sessionId,
    root: root ?? null,
    name: name ?? null,
    remote: remote ?? null,
    scope: scope ?? (projectId ? `project:${projectId}` : null),
    ts: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return file;
}

export function readActiveProject({ maxAgeMs = 24 * 60 * 60 * 1000 } = {}) {
  try {
    const data = JSON.parse(fs.readFileSync(activeProjectPath(), 'utf8'));
    if (!data || typeof data.ts !== 'string') return null;
    if (Date.now() - Date.parse(data.ts) > maxAgeMs) return null;
    return data;
  } catch {
    return null;
  }
}
