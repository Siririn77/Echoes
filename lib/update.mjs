import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Корень установки, а не текущий каталог агента: git-ветка и package.json
// лежат рядом с кодом, откуда бы его ни вызвали.
export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const run = promisify(execFile);

/**
 * Проверка обновлений. Два канала, потому что установка бывает двух видов:
 * рабочая копия из git (тогда сравниваем локальный HEAD с удалённой веткой)
 * и пакет из реестра (тогда сравниваем версию в реестре).
 *
 * Ничего не применяется само: обновление меняет код, который исполняется
 * внутри агента, поэтому по умолчанию оно только докладывается.
 */
export async function updateStatus(db, {
  config,
  now = Date.now(),
  root = PACKAGE_ROOT,
  exec = defaultExec,
  fetchImpl = globalThis.fetch,
} = {}) {
  const settings = config?.update || {};
  if (settings.enabled === false) return { skipped: 'disabled' };

  const last = await getMeta(db, 'update_check_at');
  const configured = Number(settings.checkHours);
  const hours = Number.isFinite(configured) && configured >= 0 ? configured : 24;
  if (last && now - Date.parse(last) < hours * 3600 * 1000) {
    const cached = await getMeta(db, 'update_available');
    return {
      cached: true,
      available: cached === '1',
      current: await getMeta(db, 'update_current'),
      latest: await getMeta(db, 'update_latest'),
      checkedAt: last,
    };
  }

  const kind = detectChannel(root);
  const status = kind === 'git'
    ? await checkGit(root, { exec, remote: settings.remote || 'github', branch: settings.branch || 'main' })
    : await checkRegistry({ fetchImpl, packageName: 'echoes-mcp' });

  await setMeta(db, 'update_check_at', new Date(now).toISOString());
  await setMeta(db, 'update_available', status.available ? '1' : '0');
  if (status.current) await setMeta(db, 'update_current', String(status.current));
  if (status.latest) await setMeta(db, 'update_latest', String(status.latest));
  return { ...status, channel: kind, checkedAt: new Date(now).toISOString() };
}

/** Применяет обновление. Вызывается только по явной команде или при autoApply. */
export async function applyUpdate(db, { config, root = PACKAGE_ROOT, exec = defaultExec } = {}) {
  const settings = config?.update || {};
  const kind = detectChannel(root);

  if (kind === 'git') {
    const remote = settings.remote || 'github';
    const branch = settings.branch || 'main';
    const dirty = await exec('git', ['-C', root, 'status', '--porcelain']);
    if (String(dirty.stdout || '').trim()) {
      return { applied: false, reason: 'working tree has local changes; commit or stash them first' };
    }
    const before = await exec('git', ['-C', root, 'rev-parse', '--short', 'HEAD']);
    await exec('git', ['-C', root, 'pull', '--ff-only', remote, branch]);
    const after = await exec('git', ['-C', root, 'rev-parse', '--short', 'HEAD']);
    await setMeta(db, 'update_check_at', new Date().toISOString());
    await setMeta(db, 'update_available', '0');
    return { applied: before.stdout.trim() !== after.stdout.trim(), before: before.stdout.trim(), after: after.stdout.trim() };
  }

  await exec('npm', ['install', '-g', 'echoes-mcp@latest']);
  await setMeta(db, 'update_check_at', new Date().toISOString());
  await setMeta(db, 'update_available', '0');
  return { applied: true, channel: 'npm' };
}

export function detectChannel(root) {
  try {
    if (fs.existsSync(path.join(root, '.git')) && fs.existsSync(path.join(root, 'package.json'))) return 'git';
  } catch {
    // ниже — реестр
  }
  return 'npm';
}

async function checkGit(root, { exec, remote, branch }) {
  let local;
  try {
    local = await exec('git', ['-C', root, 'rev-parse', 'HEAD']);
  } catch (error) {
    // Пустой клон или отвязанная голова: проверка не должна ронять вызывающего.
    return { available: false, error: `cannot read HEAD: ${String(error.message || error).split('\n')[0]}` };
  }
  try {
    await exec('git', ['-C', root, 'fetch', '--quiet', remote, branch]);
  } catch (error) {
    return { available: false, current: local.stdout.trim().slice(0, 10), error: String(error.message || error).split('\n')[0] };
  }
  const remoteRef = await exec('git', ['-C', root, 'rev-parse', `${remote}/${branch}`]);
  const behind = await exec('git', ['-C', root, 'rev-list', '--count', `HEAD..${remote}/${branch}`]);
  const commits = Number(String(behind.stdout || '0').trim()) || 0;
  return {
    available: commits > 0,
    behind: commits,
    current: local.stdout.trim().slice(0, 10),
    latest: remoteRef.stdout.trim().slice(0, 10),
  };
}

async function checkRegistry({ fetchImpl, packageName }) {
  const response = await fetchImpl(`https://registry.npmjs.org/${packageName}/latest`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`registry answered ${response.status}`);
  const payload = await response.json();
  const installed = await installedVersion();
  return {
    available: Boolean(payload.version && installed && payload.version !== installed),
    current: installed,
    latest: payload.version,
  };
}

async function installedVersion() {
  try {
    const here = new URL('../package.json', import.meta.url);
    return JSON.parse(fs.readFileSync(here, 'utf8')).version;
  } catch {
    return null;
  }
}

async function getMeta(db, key) {
  const row = await db.prepare('SELECT meta_value FROM meta WHERE meta_key = ?').get(key);
  return row?.meta_value ?? null;
}

async function setMeta(db, key, value) {
  await db.prepare(`INSERT INTO meta(meta_key, meta_value) VALUES (?, ?)
    ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`).run(key, String(value));
}

function defaultExec(file, args) {
  return run(file, args, { timeout: 30000 });
}
