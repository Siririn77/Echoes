import fs from 'node:fs';
import { configPath, dbPath, ensureMemoryDir } from '../paths.mjs';

export const DEFAULT_STORAGE = Object.freeze({
  driver: 'sqlite',
  sqlite: { file: null },
  postgres: {
    url: null, host: 'localhost', port: 5432, database: null, user: null, password: null,
    ssl: false, sslRejectUnauthorized: true, poolSize: 4,
  },
  mysql: {
    url: null, host: 'localhost', port: 3306, database: null, user: null, password: null,
    ssl: false, sslRejectUnauthorized: true, poolSize: 4,
  },
  libsql: {
    url: null, authToken: null,
  },
});

function cloneDefault() {
  return JSON.parse(JSON.stringify(DEFAULT_STORAGE));
}

export function readConfigFile(file = configPath()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function mergeSection(base, stored) {
  if (!stored || typeof stored !== 'object') return base;
  const merged = { ...base };
  for (const key of Object.keys(base)) {
    if (stored[key] !== undefined) merged[key] = stored[key];
  }
  return merged;
}

export function loadStorageConfig(file = configPath()) {
  const config = cloneDefault();
  const stored = readConfigFile(file).storage;
  if (!stored || typeof stored !== 'object') return config;
  if (typeof stored.driver === 'string') config.driver = stored.driver.toLowerCase();
  config.sqlite = mergeSection(config.sqlite, stored.sqlite);
  config.postgres = mergeSection(config.postgres, stored.postgres);
  config.mysql = mergeSection(config.mysql, stored.mysql);
  config.libsql = mergeSection(config.libsql, stored.libsql);
  return config;
}

export function writeStorageConfig(storage, file = configPath()) {
  ensureMemoryDir();
  const current = readConfigFile(file);
  const next = { ...current, storage };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return file;
}

export function parseDatabaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    throw new Error('invalid database URL');
  }
  const protocol = parsed.protocol.replace(':', '').toLowerCase();
  if (protocol === 'libsql') {
    const raw = String(value);
    const authToken = parsed.searchParams.get('authToken') || parsed.searchParams.get('auth_token') || null;
    if (!authToken) return { driver: 'libsql', options: { url: raw, authToken: null } };
    parsed.searchParams.delete('authToken');
    parsed.searchParams.delete('auth_token');
    return { driver: 'libsql', options: { url: parsed.toString(), authToken } };
  }
  const sslMode = parsed.searchParams.get('sslmode');
  const common = {
    url: String(value),
    host: parsed.hostname || 'localhost',
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) || null,
    user: parsed.username ? decodeURIComponent(parsed.username) : null,
    password: parsed.password ? decodeURIComponent(parsed.password) : null,
    ssl: Boolean(sslMode && sslMode !== 'disable'),
    sslRejectUnauthorized: sslMode !== 'require' && sslMode !== 'prefer',
  };
  if (protocol === 'postgres' || protocol === 'postgresql') {
    return { driver: 'postgres', options: { ...common, port: Number(parsed.port || 5432) } };
  }
  if (protocol === 'mysql' || protocol === 'mariadb') {
    return {
      driver: protocol === 'mariadb' ? 'mariadb' : 'mysql',
      options: { ...common, port: Number(parsed.port || 3306) },
    };
  }
  throw new Error(`unsupported database URL scheme: ${protocol}`);
}

function normalizeRemote(driver, section) {
  const base = driver === 'postgres' ? DEFAULT_STORAGE.postgres : DEFAULT_STORAGE.mysql;
  const merged = { ...base, ...(section || {}) };
  if (merged.url) {
    const parsed = parseDatabaseUrl(merged.url);
    const compatible = driver === 'postgres'
      ? parsed.driver === 'postgres'
      : parsed.driver === 'mysql' || parsed.driver === 'mariadb';
    if (!compatible) throw new Error(`URL scheme does not match driver ${driver}`);
    return { ...parsed.options, url: merged.url };
  }
  return {
    host: merged.host || 'localhost',
    port: Number(merged.port || base.port),
    database: merged.database || null,
    user: merged.user || null,
    password: merged.password || null,
    ssl: Boolean(merged.ssl),
    sslRejectUnauthorized: merged.sslRejectUnauthorized !== false,
    poolSize: Number(merged.poolSize || 4),
  };
}

function normalizeLibsql(section) {
  const base = DEFAULT_STORAGE.libsql;
  const merged = { ...base, ...(section || {}) };
  const url = merged.url || null;
  if (!url) throw new Error('libSQL storage requires a URL (libsql://, https:// or file:)');
  if (!/^(libsql|https?|file):/i.test(String(url))) {
    throw new Error(`not a libSQL URL: ${url}`);
  }
  return { url: String(url), authToken: merged.authToken || null };
}

function envValue(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== '') return value;
  }
  return null;
}

function envOverrides() {
  const driver = envValue('ECHOES_DRIVER', 'KIMI_MEMORY_DRIVER')?.toLowerCase() || null;
  const url = envValue('ECHOES_DATABASE_URL', 'ECHOES_URL', 'KIMI_MEMORY_DATABASE_URL', 'KIMI_MEMORY_URL');
  const sqliteFile = envValue('ECHOES_SQLITE_FILE', 'KIMI_MEMORY_SQLITE_FILE');
  const libsqlUrl = envValue('ECHOES_LIBSQL_URL', 'KIMI_MEMORY_LIBSQL_URL');
  const libsqlToken = envValue('ECHOES_LIBSQL_AUTH_TOKEN', 'KIMI_MEMORY_LIBSQL_AUTH_TOKEN');
  if (!driver && !url && !sqliteFile && !libsqlUrl) return null;
  return { driver, url, sqliteFile, libsqlUrl, libsqlToken };
}

export function resolveStorageSpec(options = {}) {
  if (typeof options === 'string') {
    return {
      driver: 'sqlite',
      dialect: 'sqlite',
      sqlite: { file: options },
      options: { file: options },
      target: options,
      configured: true,
      source: 'argument',
    };
  }

  if (options && (options.driver || options.file || options.url || options.libsql)) {
    let driver = options.driver || (options.url ? parseDatabaseUrl(options.url).driver : 'sqlite');
    driver = driver.toLowerCase();
    if (driver === 'postgres' || driver === 'postgresql') driver = 'postgres';
    if (driver === 'turso') driver = 'libsql';
    if (!['sqlite', 'postgres', 'mysql', 'mariadb', 'libsql'].includes(driver)) {
      throw new Error(`unknown storage driver: ${driver} (expected sqlite, libsql, postgres, mysql or mariadb)`);
    }
    if (driver === 'libsql') {
      const libsql = normalizeLibsql({
        ...(options.libsql || {}),
        url: options.url ?? options.libsql?.url ?? null,
        authToken: options.authToken ?? options.libsql?.authToken ?? null,
      });
      return {
        driver: 'libsql',
        dialect: 'sqlite',
        sqlite: { file: null },
        postgres: null,
        mysql: null,
        libsql,
        options: libsql,
        target: libsql.url,
        configured: true,
        source: 'argument',
      };
    }
    if (driver === 'mariadb') {
      const remote = normalizeRemote('mysql', { ...(options.mysql || options), url: options.url ?? options.mysql?.url ?? null });
      return {
        driver: 'mariadb',
        dialect: 'mysql',
        sqlite: { file: null },
        postgres: null,
        mysql: remote,
        libsql: null,
        options: { ...remote, driver: 'mariadb' },
        target: `${remote.host}:${remote.port}/${remote.database || ''}`,
        configured: true,
        source: 'argument',
      };
    }
    if (driver === 'postgres') {
      const remote = normalizeRemote('postgres', { ...(options.postgres || options), url: options.url ?? options.postgres?.url ?? null });
      return {
        driver: 'postgres',
        dialect: 'postgres',
        sqlite: { file: null },
        postgres: remote,
        mysql: null,
        libsql: null,
        options: remote,
        target: `${remote.host}:${remote.port}/${remote.database || ''}`,
        configured: true,
        source: 'argument',
      };
    }
    if (driver === 'mysql') {
      const remote = normalizeRemote('mysql', { ...(options.mysql || options), url: options.url ?? options.mysql?.url ?? null });
      return {
        driver: 'mysql',
        dialect: 'mysql',
        sqlite: { file: null },
        postgres: null,
        mysql: remote,
        libsql: null,
        options: remote,
        target: `${remote.host}:${remote.port}/${remote.database || ''}`,
        configured: true,
        source: 'argument',
      };
    }
    const file = options.file || options.sqlite?.file || dbPath();
    return {
      driver: 'sqlite',
      dialect: 'sqlite',
      sqlite: { file },
      postgres: null,
      mysql: null,
      libsql: null,
      options: { file },
      target: file,
      configured: true,
      source: 'argument',
    };
  }

  const env = envOverrides();
  if (env?.libsqlUrl) {
    return resolveStorageSpec({
      driver: 'libsql',
      url: env.libsqlUrl,
      authToken: env.libsqlToken || undefined,
    });
  }
  if (env?.url) {
    const driver = env.driver || parseDatabaseUrl(env.url).driver;
    return resolveStorageSpec({
      driver,
      url: env.url,
      authToken: env.libsqlToken || undefined,
    });
  }
  if (env?.sqliteFile) {
    return resolveStorageSpec({ driver: 'sqlite', file: env.sqliteFile });
  }
  if (env?.driver) {
    const config = loadStorageConfig();
    return resolveStorageSpec({ ...config, driver: env.driver });
  }

  const stored = readConfigFile().storage;
  const config = loadStorageConfig();
  const driver = (config.driver || 'sqlite').toLowerCase();
  if (!['sqlite', 'libsql', 'postgres', 'mysql', 'mariadb'].includes(driver)) {
    throw new Error(`unknown storage driver in config: ${driver} (expected sqlite, libsql, postgres, mysql or mariadb)`);
  }
  if (driver === 'libsql') {
    const libsql = normalizeLibsql(config.libsql);
    return {
      driver: 'libsql',
      dialect: 'sqlite',
      sqlite: { file: null },
      postgres: null,
      mysql: null,
      libsql,
      options: libsql,
      target: libsql.url,
      configured: Boolean(stored?.driver),
      source: stored?.driver ? 'config' : 'default',
    };
  }
  if (driver === 'postgres') {
    const remote = normalizeRemote('postgres', config.postgres);
    return {
      driver: 'postgres',
      dialect: 'postgres',
      sqlite: { file: null },
      postgres: remote,
      mysql: null,
      libsql: null,
      options: remote,
      target: `${remote.host}:${remote.port}/${remote.database || ''}`,
      configured: Boolean(stored?.driver),
      source: stored?.driver ? 'config' : 'default',
    };
  }
  if (driver === 'mysql' || driver === 'mariadb') {
    const remote = normalizeRemote('mysql', config.mysql);
    const effective = driver === 'mariadb' ? 'mariadb' : 'mysql';
    return {
      driver: effective,
      dialect: 'mysql',
      sqlite: { file: null },
      postgres: null,
      mysql: remote,
      libsql: null,
      options: { ...remote, driver: effective },
      target: `${remote.host}:${remote.port}/${remote.database || ''}`,
      configured: Boolean(stored?.driver),
      source: stored?.driver ? 'config' : 'default',
    };
  }
  const file = config.sqlite?.file || dbPath();
  return {
    driver: 'sqlite',
    dialect: 'sqlite',
    sqlite: { file },
    postgres: null,
    mysql: null,
    libsql: null,
    options: { file },
    target: file,
    configured: Boolean(stored?.driver),
    source: stored?.driver ? 'config' : 'default',
  };
}

export function storageStatus() {
  try {
    const spec = resolveStorageSpec();
    return {
      configured: spec.configured,
      driver: spec.driver,
      dialect: spec.dialect,
      target: spec.target,
      source: spec.source,
      configFile: configPath(),
      envOverride: Boolean(envValue('ECHOES_DATABASE_URL', 'ECHOES_URL', 'ECHOES_DRIVER', 'ECHOES_SQLITE_FILE', 'ECHOES_LIBSQL_URL', 'ECHOES_LIBSQL_AUTH_TOKEN', 'KIMI_MEMORY_DATABASE_URL', 'KIMI_MEMORY_URL', 'KIMI_MEMORY_DRIVER', 'KIMI_MEMORY_SQLITE_FILE', 'KIMI_MEMORY_LIBSQL_URL', 'KIMI_MEMORY_LIBSQL_AUTH_TOKEN')),
    };
  } catch (error) {
    return {
      configured: false,
      driver: 'invalid',
      dialect: null,
      target: null,
      source: 'config',
      configFile: configPath(),
      envOverride: Boolean(envValue('ECHOES_DATABASE_URL', 'ECHOES_URL', 'ECHOES_DRIVER', 'ECHOES_SQLITE_FILE', 'ECHOES_LIBSQL_URL', 'ECHOES_LIBSQL_AUTH_TOKEN', 'KIMI_MEMORY_DATABASE_URL', 'KIMI_MEMORY_URL', 'KIMI_MEMORY_DRIVER', 'KIMI_MEMORY_SQLITE_FILE', 'KIMI_MEMORY_LIBSQL_URL', 'KIMI_MEMORY_LIBSQL_AUTH_TOKEN')),
      error: error.message,
    };
  }
}

export function maskTarget(target) {
  const value = String(target ?? '');
  if (!value.includes('://')) return value;
  try {
    const url = new URL(value);
    if (url.password) url.password = '***';
    if (url.searchParams.has('authToken')) url.searchParams.set('authToken', '***');
    if (url.searchParams.has('auth_token')) url.searchParams.set('auth_token', '***');
    return url.toString();
  } catch {
    return value.replace(/\/\/[^@/]*@/, '//***@');
  }
}

export function describeStorageError(error) {
  if (!error) return 'unknown storage error';
  const message = String(error.message || error);
  const code = error.code || error.errno;
  const map = {
    ECONNREFUSED: 'the database server refused the connection — check host, port and that the server is running',
    ENOTFOUND: 'host name cannot be resolved — check the hostname',
    ETIMEDOUT: 'the connection timed out — check firewall rules and the port',
    '28P01': 'authentication failed — check user and password',
    '3D000': 'the database does not exist — create it or choose another name',
    '42P01': 'schema is missing — run "echoes setup" again to initialise it',
    ER_ACCESS_DENIED_ERROR: 'authentication failed — check user and password',
    ER_BAD_DB_ERROR: 'the database does not exist — create it or choose another name',
    ER_NOT_SUPPORTED_AUTH_MODE: 'the server uses an unsupported auth plugin — upgrade the server or user',
    ER_TABLEACCESS_DENIED_ERROR: 'the user lacks table permissions — grant SELECT/INSERT/UPDATE/DELETE',
  };
  const hint = map[code] || map[String(code)] || '';
  return hint ? `${message} (${hint})` : message;
}
