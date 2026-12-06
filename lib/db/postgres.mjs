import {
  SCHEMA_VERSION,
  tableStatements,
  indexStatements,
  partialUniqueStatement,
  MEMORY_COLUMNS,
  metaUpsertStatement,
} from './schema.mjs';
import { convertPlaceholders, splitStatements, isDuplicateError, isUnsupportedFeature } from './sql.mjs';

async function loadPg() {
  try {
    const module = await import('pg');
    return module.default ?? module;
  } catch (error) {
    throw new Error(`PostgreSQL support needs the "pg" package. Run "npm install" inside the plugin directory. (${error.message})`);
  }
}

function buildConfig(options = {}) {
  if (options.url) {
    let parsed;
    try {
      parsed = new URL(options.url);
    } catch {
      throw new Error('invalid PostgreSQL connection URL');
    }
    if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
      throw new Error(`not a PostgreSQL URL: ${parsed.protocol}`);
    }
    const sslMode = parsed.searchParams.get('sslmode');
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 5432),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) || undefined,
      user: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      ssl: sslMode && sslMode !== 'disable' ? true : options.ssl === true,
      sslRejectUnauthorized: sslMode === 'verify-full' ? true : options.sslRejectUnauthorized,
    };
  }
  return {
    host: options.host || 'localhost',
    port: Number(options.port || 5432),
    database: options.database || undefined,
    user: options.user || undefined,
    password: options.password || undefined,
    ssl: options.ssl === true,
    sslRejectUnauthorized: options.sslRejectUnauthorized,
  };
}

async function ensureColumns(query) {
  const result = await query(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1',
    ['memories'],
  );
  const existing = new Set(result.rows.map((row) => row.column_name));
  for (const [name, definition] of MEMORY_COLUMNS) {
    if (existing.has(name)) continue;
    const pgDefinition = definition.replace('INTEGER', 'INTEGER').replace('TEXT', 'TEXT');
    try {
      await query(`ALTER TABLE memories ADD COLUMN ${name} ${pgDefinition}`);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
}

async function applySchema(query) {
  for (const sql of tableStatements('postgres')) {
    try {
      await query(sql);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  await ensureColumns(query);
  for (const sql of indexStatements('postgres')) {
    try {
      await query(sql);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  const unique = partialUniqueStatement('postgres');
  if (unique) {
    try {
      await query(unique);
    } catch (error) {
      if (!isDuplicateError(error) && !isUnsupportedFeature(error)) throw error;
    }
  }
  await query(metaUpsertStatement('postgres'), ['schema_version', String(SCHEMA_VERSION)]);
}

async function withSchemaLock(client, fn) {
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('echoes-schema'))");
    locked = true;
  } catch (error) {
    const code = String(error.code ?? error.errno ?? '');
    const tolerated = isUnsupportedFeature(error)
      || code === '42501'
      || /advisory|hashtext|permission denied/i.test(error.message || '');
    if (!tolerated) throw error;
  }
  try {
    await fn();
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext('echoes-schema'))");
      } catch {}
    }
  }
}

export async function createPostgresAdapter(options = {}) {
  const { Pool } = await loadPg();
  const config = buildConfig(options);
  const pool = new Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.ssl
      ? { rejectUnauthorized: config.sslRejectUnauthorized !== false }
      : undefined,
    max: Math.max(1, Number(options.poolSize) || 4),
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 4000,
    application_name: 'echoes',
  });

  const query = (sql, params = []) => pool.query(convertPlaceholders(sql), params);

  const client = await pool.connect();
  try {
    await withSchemaLock(client, () => applySchema((sql, params) => client.query(convertPlaceholders(sql), params)));
  } finally {
    client.release();
  }

  const adapter = {
    driver: 'postgres',
    dialect: 'postgres',
    capabilities: {
      fts: false,
      backup: false,
      quickCheck: true,
      serverBackup: true,
    },
    async all(sql, params = []) {
      const result = await query(sql, params);
      return result.rows;
    },
    async get(sql, params = []) {
      const result = await query(sql, params);
      return result.rows[0];
    },
    async run(sql, params = []) {
      const result = await query(sql, params);
      return { changes: Number(result.rowCount || 0) };
    },
    async exec(sql) {
      for (const statement of splitStatements(sql)) {
        await pool.query(statement);
      }
    },
    async transaction(fn) {
      const tx = await pool.connect();
      try {
        await tx.query('BEGIN');
        const handle = {
          all: async (sql, params = []) => (await tx.query(convertPlaceholders(sql), params)).rows,
          get: async (sql, params = []) => (await tx.query(convertPlaceholders(sql), params)).rows[0],
          run: async (sql, params = []) => {
            const result = await tx.query(convertPlaceholders(sql), params);
            return { changes: Number(result.rowCount || 0) };
          },
          exec: async (sql) => {
            for (const statement of splitStatements(sql)) await tx.query(statement);
          },
        };
        const value = await fn(handle);
        await tx.query('COMMIT');
        return value;
      } catch (error) {
        try {
          await tx.query('ROLLBACK');
        } catch {}
        throw error;
      } finally {
        tx.release();
      }
    },
    prepare(sql) {
      return {
        all: (...params) => adapter.all(sql, params),
        get: (...params) => adapter.get(sql, params),
        run: (...params) => adapter.run(sql, params),
      };
    },
    async backup() {
      return {
        created: false,
        skipped: true,
        reason: 'PostgreSQL backups are managed by the server (pg_dump / pgBackRest)',
      };
    },
    async quickCheck() {
      const result = await pool.query('SELECT 1 AS ok');
      return result.rows[0]?.ok === 1 ? 'ok' : 'unknown';
    },
    async maintain() {
      return { vacuumed: false, freePages: null, note: 'autovacuum manages PostgreSQL storage' };
    },
    async info() {
      const result = await pool.query(
        'SELECT current_database() AS database, current_schema() AS schema, version() AS server',
      );
      const row = result.rows[0] || {};
      return {
        driver: 'postgres',
        dialect: 'postgres',
        target: `${config.host}:${config.port}/${config.database || ''}`,
        server: row.server,
        database: row.database,
        schema: row.schema,
        schemaVersion: SCHEMA_VERSION,
        bytes: null,
      };
    },
    async close() {
      await pool.end();
    },
  };

  return adapter;
}
