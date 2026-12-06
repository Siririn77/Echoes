import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, probeStorage } from './index.mjs';
import {
  configPath,
  dbPath,
  readActiveProject,
} from '../paths.mjs';
import {
  DEFAULT_STORAGE,
  loadStorageConfig,
  writeStorageConfig,
  resolveStorageSpec,
  describeStorageError,
  maskTarget,
} from './config.mjs';
import { createSqliteAdapter } from './sqlite.mjs';

export function normalizeDriver(value) {
  const driver = String(value || 'sqlite').toLowerCase();
  if (driver === 'postgresql') return 'postgres';
  if (driver === 'turso') return 'libsql';
  if (['sqlite', 'libsql', 'postgres', 'mysql', 'mariadb'].includes(driver)) return driver;
  throw new Error(`unknown storage driver: ${value} (expected sqlite, libsql, postgres, mysql or mariadb)`);
}

async function ensureMysqlDatabase(options) {
  const mysql = await import('mysql2/promise');
  const pool = mysql.default ?? mysql;
  const name = options.database;
  if (!name || !/^[A-Za-z0-9_$-]+$/.test(name)) return false;
  const connection = await pool.createConnection({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.password,
    ssl: options.ssl ? { rejectUnauthorized: options.sslRejectUnauthorized !== false } : undefined,
    connectTimeout: 4000,
  });
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    return true;
  } finally {
    await connection.end();
  }
}

export async function importFromSqlite(targetDb, { file = dbPath() } = {}) {
  if (!file || file === ':memory:' || !fs.existsSync(file)) {
    return { imported: 0, skipped: 0, source: file, found: false };
  }
  const source = await createSqliteAdapter({ file });
  let rows = [];
  try {
    rows = await source.all("SELECT * FROM memories WHERE status != 'deleted' ORDER BY created_at");
  } finally {
    await source.close();
  }
  const { importMemory } = await import('../store.mjs');
  let imported = 0;
  let skipped = 0;
  for (const row of rows) {
    const record = {
      id: row.id,
      scope: row.scope,
      projectId: row.project_id,
      sessionId: row.session_id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      importance: row.importance,
      confidence: row.confidence,
      status: row.status,
      pinned: Boolean(row.pinned),
      tags: safeJson(row.tags, []),
      meta: safeJson(row.meta, {}),
      key: row.slot_key ?? row.key ?? null,
      trust: row.trust || 'import',
      validFrom: row.valid_from,
      validTo: row.valid_to,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUsedAt: row.last_used_at,
      useCount: row.use_count,
      injectedCount: row.injected_count,
      expandedCount: row.expanded_count,
      expiresAt: row.expires_at,
      source: {
        session: row.source_session,
        turn: row.source_turn,
        path: row.source_path,
        agent: row.source_agent,
      },
    };
    try {
      const result = await importMemory(targetDb, record);
      if (result.imported) imported += 1;
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { imported, skipped, source: file, found: true };
}

function safeJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function buildStorageConfig({
  driver,
  url = null,
  host = null,
  port = null,
  database = null,
  user = null,
  password = null,
  authToken = null,
  ssl = false,
  sslRejectUnauthorized = true,
  poolSize = null,
  sqliteFile = null,
} = {}) {
  const normalized = normalizeDriver(driver);
  return {
    driver: normalized,
    sqlite: { file: sqliteFile || null },
    libsql: normalized === 'libsql'
      ? { url: url || null, authToken: authToken || null }
      : { ...DEFAULT_STORAGE.libsql },
    postgres: normalized === 'postgres'
      ? {
        url: url || null,
        host: host || (url ? null : 'localhost'),
        port: port ? Number(port) : (url ? null : 5432),
        database: database || null,
        user: user || null,
        password: password || null,
        ssl: Boolean(ssl),
        sslRejectUnauthorized: sslRejectUnauthorized !== false,
        poolSize: Number(poolSize || DEFAULT_STORAGE.postgres.poolSize),
      }
      : { ...DEFAULT_STORAGE.postgres },
    mysql: normalized === 'mysql' || normalized === 'mariadb'
      ? {
        url: url || null,
        host: host || (url ? null : 'localhost'),
        port: port ? Number(port) : (url ? null : 3306),
        database: database || null,
        user: user || null,
        password: password || null,
        ssl: Boolean(ssl),
        sslRejectUnauthorized: sslRejectUnauthorized !== false,
        poolSize: Number(poolSize || DEFAULT_STORAGE.mysql.poolSize),
      }
      : { ...DEFAULT_STORAGE.mysql },
  };
}

export async function setupStorage(options = {}) {
  const storage = buildStorageConfig(options);
  const spec = resolveStorageSpec({
    driver: storage.driver,
    url: options.url || undefined,
    host: options.host || undefined,
    port: options.port || undefined,
    database: options.database || undefined,
    user: options.user || undefined,
    password: options.password || undefined,
    authToken: options.authToken || undefined,
    ssl: options.ssl,
    sslRejectUnauthorized: options.sslRejectUnauthorized,
    file: options.sqliteFile || undefined,
  });

  if (storage.driver === 'mysql' || storage.driver === 'mariadb') {
    try {
      await probeStorage(spec);
    } catch (error) {
      const missing = error.code === 'ER_BAD_DB_ERROR' || /unknown database/i.test(error.message || '');
      if (!missing || !options.database) throw error;
      await ensureMysqlDatabase(spec.options);
    }
  }

  const database = await openDatabase(spec);
  let info;
  try {
    info = await database.info();
  } finally {
    await database.close();
  }

  let migration = { imported: 0, skipped: 0, found: false };
  const wantsMigration = options.migrateFromSqlite === true;
  if (wantsMigration && storage.driver !== 'sqlite') {
    const target = await openDatabase(spec);
    try {
      migration = await importFromSqlite(target, { file: options.sqliteFile || dbPath() });
    } finally {
      await target.close();
    }
  }

  const existing = loadStorageConfig();
  const merged = {
    driver: storage.driver,
    sqlite: options.sqliteFile ? { file: options.sqliteFile } : existing.sqlite,
    libsql: storage.driver === 'libsql' ? storage.libsql : { ...DEFAULT_STORAGE.libsql },
    postgres: storage.driver === 'postgres' ? storage.postgres : { ...DEFAULT_STORAGE.postgres },
    mysql: storage.driver === 'mysql' || storage.driver === 'mariadb' ? storage.mysql : { ...DEFAULT_STORAGE.mysql },
  };
  const file = writeStorageConfig(merged, options.configFile || configPath());

  return {
    ok: true,
    driver: storage.driver,
    target: maskTarget(spec.target),
    info: { ...info, target: maskTarget(info.target) },
    migrated: migration.imported,
    migrationSkipped: migration.skipped,
    migrationSource: migration.found ? migration.source : null,
    configured: true,
    configFile: file,
  };
}

export async function checkStorage(options = {}) {
  let spec;
  try {
    spec = resolveStorageSpec(options);
  } catch (error) {
    return { ok: false, driver: 'invalid', target: null, error: describeStorageError(error) };
  }
  try {
    const probe = await probeStorage(options);
    return {
      ok: true,
      driver: spec.driver,
      target: maskTarget(spec.target),
      info: { ...probe.info, target: maskTarget(probe.info.target) },
      memories: probe.memories,
      episodes: probe.episodes,
    };
  } catch (error) {
    return {
      ok: false,
      driver: spec.driver,
      target: maskTarget(spec.target),
      error: describeStorageError(error),
    };
  }
}

export function describeSetup() {
  const config = loadStorageConfig();
  const marker = readActiveProject();
  return {
    driver: config.driver,
    sqliteFile: config.sqlite?.file || dbPath(),
    libsql: {
      url: config.libsql?.url ? maskTarget(config.libsql.url) : null,
      hasAuthToken: Boolean(config.libsql?.authToken),
    },
    postgres: {
      host: config.postgres?.host,
      port: config.postgres?.port,
      database: config.postgres?.database,
      user: config.postgres?.user,
      ssl: Boolean(config.postgres?.ssl),
      hasPassword: Boolean(config.postgres?.password),
      hasUrl: Boolean(config.postgres?.url),
    },
    mysql: {
      host: config.mysql?.host,
      port: config.mysql?.port,
      database: config.mysql?.database,
      user: config.mysql?.user,
      ssl: Boolean(config.mysql?.ssl),
      hasPassword: Boolean(config.mysql?.password),
      hasUrl: Boolean(config.mysql?.url),
    },
    activeProject: marker ? { projectId: marker.projectId, name: marker.name } : null,
  };
}

export function countLocalSqliteMemories(file = dbPath()) {
  if (!file || file === ':memory:' || !fs.existsSync(file)) return 0;
  let raw;
  try {
    raw = new DatabaseSync(file);
    const row = raw.prepare("SELECT COUNT(*) AS n FROM memories WHERE status != 'deleted'").get();
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  } finally {
    try {
      raw?.close();
    } catch {}
  }
}

