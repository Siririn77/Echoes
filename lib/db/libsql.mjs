import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { splitStatements, isDuplicateError, isUnsupportedFeature } from './sql.mjs';

async function loadLibsql() {
  try {
    const module = await import('@libsql/client');
    return module.default ?? module;
  } catch (error) {
    throw new Error(`libSQL/Turso support needs the "@libsql/client" package. Run "npm install" inside the plugin directory. (${error.message})`);
  }
}

function filePathFromUrl(url) {
  const value = String(url ?? '');
  if (!/^file:/i.test(value)) return null;
  if (/^file::memory:(\?.*)?$/i.test(value)) return ':memory:';
  try {
    return fileURLToPath(value);
  } catch {
    return value.replace(/^file:\/*/i, '/');
  }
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

async function tableColumns(client, table) {
  try {
    const result = await client.execute(`PRAGMA table_info(${table})`);
    return new Set(result.rows.map((row) => row.name));
  } catch {
    return null;
  }
}

async function ensureLegacyMeta(client) {
  const columns = await tableColumns(client, 'meta');
  if (!columns) return;
  if (columns.has('key') && !columns.has('meta_key')) {
    try {
      await client.execute('ALTER TABLE meta RENAME COLUMN "key" TO meta_key');
    } catch {}
  }
  if (columns.has('value') && !columns.has('meta_value')) {
    try {
      await client.execute('ALTER TABLE meta RENAME COLUMN "value" TO meta_value');
    } catch {}
  }
}

async function ensureMemoryColumns(client) {
  const columns = await tableColumns(client, 'memories');
  for (const [name, definition] of MEMORY_COLUMNS) {
    if (columns?.has(name)) continue;
    try {
      await client.execute(`ALTER TABLE memories ADD COLUMN ${name} ${definition}`);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  if (columns?.has('key')) {
    try {
      await client.execute('UPDATE memories SET slot_key = "key" WHERE slot_key IS NULL AND "key" IS NOT NULL');
    } catch {}
    try {
      await client.execute('DROP INDEX IF EXISTS idx_memories_key_active');
    } catch {}
    try {
      await client.execute('DROP INDEX IF EXISTS idx_memories_key');
    } catch {}
  }
}

async function applySchema(client) {
  for (const sql of tableStatements('sqlite')) {
    try {
      await client.execute(sql);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  await ensureLegacyMeta(client);
  await ensureMemoryColumns(client);

  for (const sql of indexStatements('sqlite')) {
    try {
      await client.execute(sql);
    } catch (error) {
      if (!isDuplicateError(error) && !isUnsupportedFeature(error)) throw error;
    }
  }
  const unique = partialUniqueStatement('sqlite');
  if (unique) {
    try {
      await client.execute(unique);
    } catch (error) {
      if (!isDuplicateError(error) && !isUnsupportedFeature(error)) throw error;
    }
  }

  let fts = true;
  for (const sql of [...FTS_STATEMENTS, ...FTS_TRIGRAM_STATEMENTS]) {
    try {
      await client.execute(sql);
    } catch (error) {
      if (!isUnsupportedFeature(error) && !/fts5|virtual table|no such module/i.test(error.message || '')) {
        throw error;
      }
      fts = false;
      break;
    }
  }
  if (fts) {
    for (const table of ['memories_fts', 'memories_fts_tri']) {
      try {
        await client.execute(`INSERT INTO ${table}(${table}) VALUES ('rebuild')`);
      } catch {}
    }
  }

  try {
    await client.execute({
      sql: metaUpsertStatement('sqlite'),
      args: ['schema_version', String(SCHEMA_VERSION)],
    });
  } catch {}
  return fts;
}

export async function createLibsqlAdapter({ url, authToken } = {}) {
  if (!url) throw new Error('libSQL requires a URL (libsql://, https:// or file:)');
  const file = filePathFromUrl(url);
  if (file && file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  const { createClient } = await loadLibsql();
  const client = createClient({ url, authToken: authToken || undefined });

  if (file) {
    for (const pragma of ['PRAGMA journal_mode = WAL', 'PRAGMA busy_timeout = 5000', 'PRAGMA foreign_keys = ON']) {
      try {
        await client.execute(pragma);
      } catch {}
    }
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }

  const fts = await applySchema(client);

  const all = async (sql, params = []) => {
    const result = await client.execute({ sql, args: params });
    return result.rows;
  };
  const get = async (sql, params = []) => {
    const result = await client.execute({ sql, args: params });
    return result.rows[0];
  };
  const run = async (sql, params = []) => {
    const result = await client.execute({ sql, args: params });
    return {
      changes: Number(result.rowsAffected || 0),
      lastInsertRowid: result.lastInsertRowid,
    };
  };
  const exec = async (sql) => {
    for (const statement of splitStatements(sql)) await client.execute(statement);
  };

  const adapter = {
    driver: 'libsql',
    dialect: 'sqlite',
    url,
    file,
    capabilities: {
      fts,
      backup: Boolean(file) && file !== ':memory:',
      quickCheck: true,
      serverBackup: !file,
    },
    all,
    get,
    run,
    exec,
    async transaction(fn) {
      if (typeof client.transaction !== 'function') return fn({ all, get, run, exec });
      let tx;
      try {
        tx = await client.transaction('write');
      } catch (error) {
        if (isUnsupportedFeature(error) || /transaction/i.test(error.message || '')) {
          return fn({ all, get, run, exec });
        }
        throw error;
      }
      const handle = {
        all: async (sql, params = []) => (await tx.execute({ sql, args: params })).rows,
        get: async (sql, params = []) => (await tx.execute({ sql, args: params })).rows[0],
        run: async (sql, params = []) => {
          const result = await tx.execute({ sql, args: params });
          return {
            changes: Number(result.rowsAffected || 0),
            lastInsertRowid: result.lastInsertRowid,
          };
        },
        exec: async (sql) => {
          for (const statement of splitStatements(sql)) await tx.execute(statement);
        },
      };
      try {
        const value = await fn(handle);
        await tx.commit();
        return value;
      } catch (error) {
        try {
          await tx.rollback();
        } catch {}
        throw error;
      }
    },
    prepare(sql) {
      return {
        all: (...params) => all(sql, params),
        get: (...params) => get(sql, params),
        run: (...params) => run(sql, params),
      };
    },
    async backup({ dir, keep = 7, now = new Date() } = {}) {
      if (!file || file === ':memory:') {
        return {
          created: false,
          skipped: true,
          reason: file === ':memory:' ? 'in-memory database' : 'libSQL/Turso backups are managed by the server or provider',
        };
      }
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const day = now.toISOString().slice(0, 10);
        const target = path.join(dir, `memory-${day}.db`);
        if (fs.existsSync(target)) return { created: false, file: target, removed: 0 };
        await client.execute(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
        try {
          fs.chmodSync(target, 0o600);
        } catch {}
        return { created: true, file: target, removed: rotateBackups(dir, keep) };
      } catch (error) {
        return { created: false, file: null, removed: 0, error: error.message };
      }
    },
    async quickCheck() {
      try {
        const result = await client.execute('PRAGMA quick_check');
        const row = result.rows[0];
        return row ? String(Object.values(row)[0]) : 'unknown';
      } catch {
        try {
          await client.execute('SELECT 1');
          return 'ok';
        } catch (error) {
          return `error: ${error.message}`;
        }
      }
    },
    async maintain() {
      try {
        await client.execute('PRAGMA optimize');
      } catch {}
      return {
        vacuumed: false,
        freePages: null,
        note: file
          ? 'libSQL local files use SQLite storage; VACUUM is not run automatically'
          : 'libSQL/Turso storage is maintained by the server or provider',
      };
    },
    async info() {
      let server = null;
      try {
        const result = await client.execute('SELECT sqlite_version() AS v');
        if (result.rows[0]?.v) server = `libSQL ${result.rows[0].v}`;
      } catch {}
      return {
        driver: 'libsql',
        dialect: 'sqlite',
        target: url,
        server,
        database: null,
        schemaVersion: SCHEMA_VERSION,
        bytes: null,
      };
    },
    async close() {
      try {
        await client.close();
      } catch {}
    },
  };

  return adapter;
}
