import fs from 'node:fs';
import { SCHEMA_VERSION } from './db/schema.mjs';
import { backupsDir, configPath } from './paths.mjs';
import { memoryStats } from './store.mjs';
import { profileStatus } from './profile.mjs';
import { readHandoff } from './handoff.mjs';
import { readProjectMap } from './project-map.mjs';
import { conflictReport } from './conflicts.mjs';
import { HOOK_ENTRY_PATH, hostStatus } from './hosts.mjs';

function modeOf(file) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return null;
  }
}

function backupState(now) {
  const dir = backupsDir();
  let entries = [];
  try {
    entries = fs.readdirSync(dir)
      .filter((name) => /\.(?:db|sqlite|sqlite3)$/i.test(name))
      .map((name) => {
        const file = `${dir}/${name}`;
        try {
          return { name, mtime: fs.statSync(file).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((left, right) => right.mtime - left.mtime);
  } catch {}

  if (entries.length === 0) return { count: 0, latest: null, ageDays: null };
  const latest = entries[0];
  return {
    count: entries.length,
    latest: latest.name,
    ageDays: Number(((now - latest.mtime) / 86400000).toFixed(1)),
  };
}

export async function runDoctor(db, {
  config,
  projectId,
  deep = false,
  now = Date.now(),
} = {}) {
  const checks = [];
  const warnings = [];

  let ping = true;
  try {
    await db.get('SELECT 1 AS ok');
  } catch {
    ping = false;
  }
  checks.push({ name: 'connection', ok: ping, detail: ping ? 'responds to SELECT 1' : 'SELECT 1 failed' });

  const info = await db.info();
  const schemaRow = await db.get("SELECT meta_value FROM meta WHERE meta_key = 'schema_version'");
  const actualSchema = Number(schemaRow?.meta_value);
  const schemaOk = actualSchema === SCHEMA_VERSION;
  checks.push({
    name: 'schema',
    ok: schemaOk,
    detail: `stored ${Number.isFinite(actualSchema) ? actualSchema : 'missing'}, expected ${SCHEMA_VERSION}`,
  });
  if (!schemaOk) warnings.push(`schema version mismatch: stored ${actualSchema || 'missing'}, expected ${SCHEMA_VERSION}`);

  const hosts = hostStatus({ cwd: process.cwd() });
  const configuredHosts = hosts.filter((host) => host.id !== 'kimi' && host.configured);
  checks.push({
    name: 'hosts',
    ok: true,
    detail: configuredHosts.length > 0
      ? configuredHosts.map((host) => host.id).join(', ')
      : 'no host configs in this project',
  });
  for (const host of configuredHosts) {
    let detail = host.configPath;
    let ok = true;
    try {
      const content = fs.readFileSync(host.configPath, 'utf8');
      const escaped = JSON.stringify(HOOK_ENTRY_PATH).slice(1, -1);
      if (!content.includes(HOOK_ENTRY_PATH) && !content.includes(escaped)) {
        ok = false;
        detail = `hook path is stale in ${host.configPath}`;
      }
    } catch (error) {
      ok = false;
      detail = `cannot read ${host.configPath}: ${error.message}`;
    }
    checks.push({ name: `host ${host.id}`, ok, detail });
    if (!ok) warnings.push(`host ${host.id}: ${detail}`);
  }

  const stats = await memoryStats(db);
  checks.push({
    name: 'rows',
    ok: stats.total >= 0,
    detail: `${stats.total} memories, ${stats.episodes} episodes, ${stats.injections} injections`,
  });

  const configMode = modeOf(configPath());
  const configOk = configMode === null || configMode === 0o600;
  checks.push({
    name: 'config permissions',
    ok: configOk,
    detail: configMode === null ? 'config.json not found (defaults may apply)' : `0${configMode.toString(8)}`,
  });
  if (!configOk) warnings.push(`config.json permissions are 0${configMode.toString(8)}, expected 0600`);

  if (db.file && db.file !== ':memory:') {
    const fileMode = modeOf(db.file);
    const fileOk = fileMode === null || fileMode === 0o600;
    checks.push({
      name: 'database permissions',
      ok: fileOk,
      detail: fileMode === null ? db.file : `0${fileMode.toString(8)}`,
    });
    if (!fileOk) warnings.push(`database file permissions are 0${fileMode.toString(8)}, expected 0600`);
  }

  const profile = await profileStatus(db);
  checks.push({
    name: 'profile',
    ok: true,
    detail: profile.complete ? 'complete' : `missing ${profile.missing.join(', ')}`,
  });
  if (!profile.complete) warnings.push(`personality snapshot is incomplete: ${profile.missing.join(', ')}`);

  const handoff = projectId
    ? await readHandoff(db, { projectId, staleDays: config.handoffStaleDays, now })
    : null;
  checks.push({
    name: 'handoff',
    ok: true,
    detail: handoff ? (handoff.stale ? 'stale' : 'fresh') : 'none',
  });
  if (handoff?.stale) warnings.push('session handoff is stale');

  const projectMap = projectId
    ? await readProjectMap(db, { projectId, staleDays: config.projectMapStaleDays, now })
    : null;
  checks.push({
    name: 'project map',
    ok: true,
    detail: projectMap ? (projectMap.stale ? 'stale' : 'fresh') : 'none',
  });
  if (!projectMap) warnings.push('no project map');
  else if (projectMap.stale) warnings.push('project map is stale');

  const backups = backupState(now);
  checks.push({
    name: 'backup',
    ok: true,
    detail: backups.count > 0 ? `${backups.count} file(s), latest ${backups.latest}` : 'none',
  });
  if (db.capabilities.backup && stats.total > 0 && backups.count === 0) {
    warnings.push('no local backup found');
  }

  if (stats.failed > 0) warnings.push(`${stats.failed} memories have failure feedback`);
  if (stats.rawEpisodes >= (config.distillNudgeThreshold || 20)) {
    warnings.push(`${stats.rawEpisodes} raw episodes are waiting for distillation`);
  }

  let conflicts = null;
  if (deep) {
    conflicts = await conflictReport(db, {
      projectId,
      limit: 20,
      scanLimit: 200,
      threshold: 0.55,
    });
    checks.push({
      name: 'conflicts',
      ok: true,
      detail: `${conflicts.counts.explicit} explicit, ${conflicts.counts.possible} possible`,
    });
    if (conflicts.counts.explicit + conflicts.counts.possible > 0) {
      warnings.push(`${conflicts.counts.explicit + conflicts.counts.possible} unresolved conflict(s)`);
    }
  }

  return {
    ok: ping && schemaOk,
    driver: info.driver,
    target: info.target,
    schemaVersion: actualSchema,
    expectedSchemaVersion: SCHEMA_VERSION,
    capabilities: db.capabilities,
    checks,
    warnings,
    stats: {
      total: stats.total,
      active: stats.byStatus.active,
      pinned: stats.pinned,
      protected: stats.protected,
      failed: stats.failed,
      lessons: stats.lessons,
      procedures: stats.procedures,
      rawEpisodes: stats.rawEpisodes,
      injections: stats.injections,
      dbBytes: stats.dbBytes,
    },
    profile: { complete: profile.complete, missing: profile.missing },
    handoff: handoff ? { id: handoff.memory.id, stale: handoff.stale, ageDays: Number(handoff.ageDays.toFixed(1)) } : null,
    backups,
    conflicts: conflicts ? conflicts.counts : null,
  };
}
