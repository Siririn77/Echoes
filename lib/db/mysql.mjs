import {
  SCHEMA_VERSION,
  tableStatements,
  indexStatements,
  MEMORY_COLUMNS,
  metaUpsertStatement,
} from './schema.mjs';
import { splitStatements, isDuplicateError } from './sql.mjs';

async function loadMysql() {
  try {
    const module = await import('mysql2/promise');
    return module.default ?? module;
  } catch (error) {
    throw new Error(`MySQL/MariaDB support needs the "mysql2" package. Run "npm install" inside the plugin directory. (${error.message})`);
  }
}

export function buildConfig(options = {}) {
  if (options.url) {
    let parsed;
    try {
      parsed = new URL(options.url);
    } catch {
      throw new Error('invalid MySQL/MariaDB connection URL');
    }
    if (!/^(mysql|mariadb):$/.test(parsed.protocol)) {
      throw new Error(`not a MySQL/MariaDB URL: ${parsed.protocol}`);
    }
    const sslMode = parsed.searchParams.get('sslmode');
    const protocolDialect = parsed.protocol === 'mariadb:' ? 'mariadb' : 'mysql';
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) || undefined,
      user: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      ssl: sslMode && sslMode !== 'disable' ? true : options.ssl === true,
      sslRejectUnauthorized: sslMode === 'verify-full' ? true : options.sslRejectUnauthorized,
      allowPublicKeyRetrieval: options.allowPublicKeyRetrieval,
      dialect: options.driver === 'mariadb' || options.driver === 'mysql' ? options.driver : protocolDialect,
    };
  }
  return {
    host: options.host || 'localhost',
    port: Number(options.port || 3306),
    database: options.database || undefined,
    user: options.user || undefined,
    password: options.password || undefined,
    ssl: options.ssl === true,
    sslRejectUnauthorized: options.sslRejectUnauthorized,
    allowPublicKeyRetrieval: options.allowPublicKeyRetrieval,
    dialect: options.driver === 'mariadb' ? 'mariadb' : 'mysql',
  };
}

async function ensureColumns(pool) {
  const [rows] = await pool.query(
    'SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?',
    ['memories'],
  );
  const existing = new Set(rows.map((row) => row.COLUMN_NAME || row.column_name));
  for (const [name, definition] of MEMORY_COLUMNS) {
    if (existing.has(name)) continue;
    const mysqlDefinition = definition
      .replace(/\bINTEGER\b/g, 'INT')
      .replace(/\bTEXT\b/g, 'TEXT');
    try {
      await pool.query(`ALTER TABLE memories ADD COLUMN ${name} ${mysqlDefinition}`);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
}

async function applySchema(pool) {
  for (const sql of tableStatements('mysql')) {
    try {
      await pool.query(sql);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  await ensureColumns(pool);
  for (const sql of indexStatements('mysql')) {
    try {
      await pool.query(sql);
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
    }
  }
  await pool.query(metaUpsertStatement('mysql'), ['schema_version', String(SCHEMA_VERSION)]);
}

export async function createMysqlAdapter(options = {}) {
  const mysql = await loadMysql();
  const config = buildConfig(options);
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.ssl
      ? { rejectUnauthorized: config.sslRejectUnauthorized !== false }
      : undefined,
    // MySQL 8 defaults to caching_sha2_password. Over a plain TCP connection the
    // driver must fetch the server's RSA key to finish the handshake, and mysql2
    // refuses that by default, so every fresh MySQL 8 install fails to connect.
    // The risk it guards against is a man in the middle substituting the key; on a
    // loopback or trusted network that price is not worth a broken default. TLS
    // connections do not need it. `allowPublicKeyRetrieval: false` opts out.
    allowPublicKeyRetrieval: config.allowPublicKeyRetrieval ?? !config.ssl,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: Math.max(1, Number(options.poolSize) || 4),
    maxIdle: Math.max(1, Number(options.poolSize) || 4),
    idleTimeout: 10000,
    connectTimeout: 4000,
    queueLimit: 0,
    supportBigNumbers: true,
    bigNumberStrings: false,
    decimalNumbers: true,
    dateStrings: true,
  });

  const poolQuery = (sql, params = []) => pool.query(sql, params);

  await applySchema(pool);

  const adapter = {
    driver: config.dialect === 'mariadb' ? 'mariadb' : 'mysql',
    dialect: 'mysql',
    capabilities: {
      fts: false,
      backup: false,
      quickCheck: true,
      serverBackup: true,
    },
    async all(sql, params = []) {
      const [rows] = await poolQuery(sql, params);
      return Array.isArray(rows) ? rows : [];
    },
    async get(sql, params = []) {
      const [rows] = await poolQuery(sql, params);
      return Array.isArray(rows) ? rows[0] : undefined;
    },
    async run(sql, params = []) {
      const [result] = await poolQuery(sql, params);
      return { changes: Number(result?.affectedRows || 0), insertId: result?.insertId };
    },
    async exec(sql) {
      for (const statement of splitStatements(sql)) {
        await pool.query(statement);
      }
    },
    async transaction(fn) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const handle = {
          all: async (sql, params = []) => {
            const [rows] = await connection.query(sql, params);
            return Array.isArray(rows) ? rows : [];
          },
          get: async (sql, params = []) => {
            const [rows] = await connection.query(sql, params);
            return Array.isArray(rows) ? rows[0] : undefined;
          },
          run: async (sql, params = []) => {
            const [result] = await connection.query(sql, params);
            return { changes: Number(result?.affectedRows || 0), insertId: result?.insertId };
          },
          exec: async (sql) => {
            for (const statement of splitStatements(sql)) await connection.query(statement);
          },
        };
        const value = await fn(handle);
        await connection.commit();
        return value;
      } catch (error) {
        try {
          await connection.rollback();
        } catch {}
        throw error;
      } finally {
        connection.release();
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
        reason: 'MySQL/MariaDB backups are managed by the server (mysqldump / mariabackup)',
      };
    },
    async quickCheck() {
      const [rows] = await pool.query('SELECT 1 AS ok');
      return rows[0]?.ok === 1 ? 'ok' : 'unknown';
    },
    async maintain() {
      return {
        vacuumed: false,
        freePages: null,
        note: 'InnoDB performs its own maintenance; OPTIMIZE TABLE may be run manually',
      };
    },
    async info() {
      const [rows] = await pool.query('SELECT DATABASE() AS db, VERSION() AS server');
      const row = rows[0] || {};
      return {
        driver: adapter.driver,
        dialect: 'mysql',
        target: `${config.host}:${config.port}/${config.database || ''}`,
        server: row.server,
        database: row.db,
        schema: row.db,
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
