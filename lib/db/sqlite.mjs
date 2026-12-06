import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SCHEMA_VERSION,
  tableStatements,
  indexStatements,
  partialUniqueStatement,
  FTS_STATEMENTS,
  FTS_TRIGRAM_STATEMENTS,
  MEMORY_COLUMNS,
  metaUpsertStatement,
} from './schema.mjs';

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
}

function renameLegacyMeta(db) {
  if (!tableExists(db, 'meta')) return;
  const columns = columnsOf(db, 'meta');
  if (columns.has('key') && !columns.has('meta_key')) {
    db.exec('ALTER TABLE meta RENAME COLUMN "key" TO meta_key');
  }
  if (columns.has('value') && !columns.has('meta_value')) {
    db.exec('ALTER TABLE meta RENAME COLUMN "value" TO meta_value');
  }
}

function ensureMemoryColumns(db) {
  const columns = columnsOf(db, 'memories');
  for (const [name, definition] of MEMORY_COLUMNS) {
    if (!columns.has(name)) db.exec(`ALTER TABLE memories ADD COLUMN ${name} ${definition}`);
  }
  if (columns.has('key')) {
    db.exec('UPDATE memories SET slot_key = "key" WHERE slot_key IS NULL AND "key" IS NOT NULL');
    db.exec('DROP INDEX IF EXISTS idx_memories_key_active');
    db.exec('DROP INDEX IF EXISTS idx_memories_key');
  }
}

function applySchema(db) {
  for (const sql of tableStatements('sqlite')) db.exec(sql);
  renameLegacyMeta(db);
  ensureMemoryColumns(db);
  for (const sql of indexStatements('sqlite')) db.exec(sql);
  const unique = partialUniqueStatement('sqlite');
  if (unique) db.exec(unique);

  const hadWordFts = tableExists(db, 'memories_fts');
  for (const sql of FTS_STATEMENTS) db.exec(sql);
  if (!hadWordFts) db.exec("INSERT INTO memories_fts(memories_fts) VALUES ('rebuild')");

  const hadTrigramFts = tableExists(db, 'memories_fts_tri');
  for (const sql of FTS_TRIGRAM_STATEMENTS) db.exec(sql);
  if (!hadTrigramFts) db.exec("INSERT INTO memories_fts_tri(memories_fts_tri) VALUES ('rebuild')");

  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  db.prepare(metaUpsertStatement('sqlite')).run('schema_version', String(SCHEMA_VERSION));
}

function rotateBackups(dir, keep) {
  const entries = fs.readdirSync(dir)
    .filter((name) => /^memory-\d{4}-\d{2}-\d{2}\.db$/.test(name))
    .sort()
    .reverse();
  let removed = 0;
  for (const name of entries.slice(Math.max(1, keep))) {
    try {
      fs.unlinkSync(path.join(dir, name));
      removed += 1;
    } catch {}
  }
  return removed;
}

export async function createSqliteAdapter({ file }) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA busy_timeout = 5000;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA synchronous = NORMAL;');
  applySchema(raw);
  if (file !== ':memory:') {
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }

  const adapter = {
    driver: 'sqlite',
    dialect: 'sqlite',
    file,
    capabilities: {
      fts: true,
      backup: true,
      quickCheck: true,
      serverBackup: false,
    },
    async all(sql, params = []) {
      return raw.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      return raw.prepare(sql).get(...params);
    },
    async run(sql, params = []) {
      const result = raw.prepare(sql).run(...params);
      return { changes: Number(result.changes || 0), lastInsertRowid: result.lastInsertRowid };
    },
    async exec(sql) {
      raw.exec(sql);
    },
    async transaction(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const value = await fn(adapter);
        raw.exec('COMMIT');
        return value;
      } catch (error) {
        try {
          raw.exec('ROLLBACK');
        } catch {}
        throw error;
      }
    },
    prepare(sql) {
      return {
        all: (...params) => adapter.all(sql, params),
        get: (...params) => adapter.get(sql, params),
        run: (...params) => adapter.run(sql, params),
      };
    },
    async backup({ dir, keep = 7, now = new Date() } = {}) {
      if (file === ':memory:') return { created: false, skipped: true, reason: 'in-memory database' };
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const day = now.toISOString().slice(0, 10);
        const target = path.join(dir, `memory-${day}.db`);
        if (fs.existsSync(target)) return { created: false, file: target, removed: 0 };
        raw.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
        try {
          fs.chmodSync(target, 0o600);
        } catch {}
        return { created: true, file: target, removed: rotateBackups(dir, keep) };
      } catch (error) {
        return { created: false, file: null, removed: 0, error: error.message };
      }
    },
    async quickCheck() {
      const row = raw.prepare('PRAGMA quick_check').get();
      return row ? String(Object.values(row)[0]) : 'unknown';
    },
    async maintain() {
      raw.exec('PRAGMA optimize;');
      const freePages = Number(raw.prepare('PRAGMA freelist_count').get().freelist_count || 0);
      let vacuumed = false;
      if (freePages >= 500) {
        raw.exec('VACUUM;');
        vacuumed = true;
      }
      return { vacuumed, freePages };
    },
    async info() {
      const pageCount = Number(raw.prepare('PRAGMA page_count').get().page_count);
      const pageSize = Number(raw.prepare('PRAGMA page_size').get().page_size);
      return {
        driver: 'sqlite',
        dialect: 'sqlite',
        target: file,
        server: null,
        database: null,
        schemaVersion: SCHEMA_VERSION,
        bytes: pageCount * pageSize,
      };
    },
    async close() {
      try {
        raw.close();
      } catch {}
    },
  };

  return adapter;
}
