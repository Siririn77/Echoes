import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertPlaceholders,
  splitStatements,
  scalarMax,
  metaUpsertSql,
  insertIgnoreSql,
  escapeLike,
  isUnsupportedFeature,
} from '../../lib/db/sql.mjs';
import {
  tableStatements,
  indexStatements,
  partialUniqueStatement,
} from '../../lib/db/schema.mjs';
import { resolveStorageSpec, parseDatabaseUrl, maskTarget } from '../../lib/db/config.mjs';

test('converts question-mark placeholders without touching quoted text', () => {
  assert.equal(convertPlaceholders('SELECT * FROM t WHERE a = ? AND b = ?'), 'SELECT * FROM t WHERE a = $1 AND b = $2');
  assert.equal(convertPlaceholders("SELECT '?' AS q, ? AS v"), "SELECT '?' AS q, $1 AS v");
  assert.equal(convertPlaceholders('SELECT "?" AS q, ? AS v'), 'SELECT "?" AS q, $1 AS v');
});

test('splits multi-statement SQL and respects quotes and comments', () => {
  assert.deepEqual(splitStatements('CREATE TABLE a (x TEXT); CREATE INDEX i ON a(x)'), [
    'CREATE TABLE a (x TEXT)',
    'CREATE INDEX i ON a(x)',
  ]);
  assert.equal(splitStatements("INSERT INTO a VALUES (';');").length, 1);
  assert.equal(splitStatements('SELECT 1 -- ; not a split\n; SELECT 2').length, 2);
});

test('escapeLike protects percent, underscore and the escape char', () => {
  assert.equal(escapeLike('50%_off!'), '50!%!_off!!');
});

test('dialect helpers produce the right SQL', () => {
  assert.equal(scalarMax('sqlite'), 'MAX');
  assert.equal(scalarMax('postgres'), 'GREATEST');
  assert.match(metaUpsertSql('mysql'), /ON DUPLICATE KEY UPDATE/);
  assert.match(metaUpsertSql('postgres'), /ON CONFLICT\(meta_key\)/);
  assert.match(insertIgnoreSql('mysql', 'links', ['src', 'dst']), /^INSERT IGNORE INTO links/);
  assert.match(insertIgnoreSql('postgres', 'links', ['src', 'dst']), /ON CONFLICT DO NOTHING/);
});

test('unsupported-feature detection is narrow', () => {
  assert.equal(isUnsupportedFeature({ code: '0A000', message: 'nope' }), true);
  assert.equal(isUnsupportedFeature({ message: 'unknown function: pg_advisory_lock()' }), true);
  assert.equal(isUnsupportedFeature({ message: 'no such module: fts5' }), true);
  assert.equal(isUnsupportedFeature({ message: 'syntax error' }), false);
  assert.equal(isUnsupportedFeature({ code: '42P01', message: 'undefined table' }), false);
});

test('MySQL schema uses portable types and a generated active-slot index', () => {
  const ddl = tableStatements('mysql').join('\n');
  assert.match(ddl, /AUTO_INCREMENT/);
  assert.match(ddl, /DOUBLE/);
  assert.match(ddl, /active_slot_key VARCHAR\(200\) GENERATED ALWAYS AS/);
  assert.match(ddl, /UNIQUE KEY uq_memories_active_slot/);
  assert.match(ddl, /utf8mb4_unicode_ci/);
  assert.doesNotMatch(ddl, /AUTOINCREMENT/);
  assert.doesNotMatch(ddl, /BIGSERIAL/);
  assert.equal(partialUniqueStatement('mysql'), null);
});

test('PostgreSQL and SQLite schemas use their identity and partial index forms', () => {
  const pg = tableStatements('postgres').join('\n');
  assert.match(pg, /BIGSERIAL PRIMARY KEY/);
  assert.match(pg, /DOUBLE PRECISION/);
  assert.match(partialUniqueStatement('postgres'), /WHERE slot_key IS NOT NULL/);

  const sqlite = tableStatements('sqlite').join('\n');
  assert.match(sqlite, /INTEGER PRIMARY KEY AUTOINCREMENT/);
  assert.match(partialUniqueStatement('sqlite'), /WHERE slot_key IS NOT NULL/);
});

test('index statements avoid unsupported IF NOT EXISTS on MySQL', () => {
  for (const sql of indexStatements('mysql')) {
    assert.doesNotMatch(sql, /IF NOT EXISTS/);
  }
  assert.ok(indexStatements('postgres').every((sql) => sql.includes('IF NOT EXISTS')));
});

test('database URLs parse into drivers and options', () => {
  const pg = parseDatabaseUrl('postgres://alice:s3cret@db.example.com:5433/kimi?sslmode=require');
  assert.equal(pg.driver, 'postgres');
  assert.equal(pg.options.host, 'db.example.com');
  assert.equal(pg.options.port, 5433);
  assert.equal(pg.options.database, 'kimi');
  assert.equal(pg.options.user, 'alice');
  assert.equal(pg.options.password, 's3cret');
  assert.equal(pg.options.ssl, true);

  const maria = parseDatabaseUrl('mariadb://root:pw@127.0.0.1:3307/echoes');
  assert.equal(maria.driver, 'mariadb');
  assert.equal(maria.options.port, 3307);

  const libsql = parseDatabaseUrl('libsql://db-name.turso.io?authToken=secret');
  assert.equal(libsql.driver, 'libsql');
  assert.equal(libsql.options.authToken, 'secret');
  assert.ok(!libsql.options.url.includes('authToken'));

  assert.throws(() => parseDatabaseUrl('redis://localhost'), /unsupported database URL/);
});

test('ECHOES_* environment variables work and legacy KIMI_MEMORY_* still resolve', () => {
  const saved = {
    ECHOES_DRIVER: process.env.ECHOES_DRIVER,
    ECHOES_SQLITE_FILE: process.env.ECHOES_SQLITE_FILE,
    KIMI_MEMORY_DRIVER: process.env.KIMI_MEMORY_DRIVER,
    KIMI_MEMORY_SQLITE_FILE: process.env.KIMI_MEMORY_SQLITE_FILE,
  };
  try {
    delete process.env.ECHOES_DRIVER;
    delete process.env.ECHOES_SQLITE_FILE;
    delete process.env.KIMI_MEMORY_DRIVER;
    delete process.env.KIMI_MEMORY_SQLITE_FILE;

    process.env.ECHOES_DRIVER = 'sqlite';
    process.env.ECHOES_SQLITE_FILE = '/tmp/echoes-env.db';
    assert.equal(resolveStorageSpec().options.file, '/tmp/echoes-env.db');

    delete process.env.ECHOES_DRIVER;
    delete process.env.ECHOES_SQLITE_FILE;
    process.env.KIMI_MEMORY_DRIVER = 'sqlite';
    process.env.KIMI_MEMORY_SQLITE_FILE = '/tmp/legacy-env.db';
    assert.equal(resolveStorageSpec().options.file, '/tmp/legacy-env.db');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('storage spec resolution honours the driver and masks secrets', () => {
  const postgres = resolveStorageSpec({
    driver: 'postgres',
    url: 'postgres://alice:s3cret@db.example.com:5432/kimi',
  });
  assert.equal(postgres.driver, 'postgres');
  assert.equal(postgres.dialect, 'postgres');
  assert.equal(postgres.configured, true);
  assert.equal(maskTarget(postgres.target), 'db.example.com:5432/kimi');

  const mariadb = resolveStorageSpec({ driver: 'mariadb', url: 'mariadb://root:pw@127.0.0.1:3306/kimi' });
  assert.equal(mariadb.driver, 'mariadb');
  assert.equal(mariadb.dialect, 'mysql');

  const sqlite = resolveStorageSpec(':memory:');
  assert.equal(sqlite.driver, 'sqlite');
  assert.equal(sqlite.options.file, ':memory:');

  const libsql = resolveStorageSpec({
    driver: 'libsql',
    url: 'libsql://db-name.turso.io',
    authToken: 'secret',
  });
  assert.equal(libsql.driver, 'libsql');
  assert.equal(libsql.dialect, 'sqlite');
  assert.equal(libsql.configured, true);
  assert.equal(libsql.options.authToken, 'secret');

  const turso = resolveStorageSpec({ driver: 'turso', url: 'https://db-name.turso.io' });
  assert.equal(turso.driver, 'libsql');
  assert.equal(turso.dialect, 'sqlite');
});

test('maskTarget hides libSQL auth tokens', () => {
  const masked = maskTarget('libsql://db-name.turso.io?authToken=secret');
  assert.ok(masked.includes('authToken=***'));
  assert.ok(!masked.includes('secret'));
});
