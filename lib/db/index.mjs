import { resolveStorageSpec, describeStorageError } from './config.mjs';

export { resolveStorageSpec, storageStatus, maskTarget, describeStorageError } from './config.mjs';

export async function openDatabase(options = {}) {
  const spec = resolveStorageSpec(options);
  try {
    if (spec.driver === 'libsql') {
      const { createLibsqlAdapter } = await import('./libsql.mjs');
      return await createLibsqlAdapter(spec.options);
    }
    if (spec.driver === 'postgres') {
      const { createPostgresAdapter } = await import('./postgres.mjs');
      return await createPostgresAdapter(spec.options);
    }
    if (spec.driver === 'mysql' || spec.driver === 'mariadb') {
      const { createMysqlAdapter } = await import('./mysql.mjs');
      return await createMysqlAdapter({
        ...spec.options,
        driver: spec.driver,
      });
    }
    const { createSqliteAdapter } = await import('./sqlite.mjs');
    return await createSqliteAdapter({ file: spec.options.file || spec.sqlite?.file || ':memory:' });
  } catch (error) {
    error.message = describeStorageError(error);
    error.storageDriver = spec.driver;
    error.storageTarget = spec.target;
    throw error;
  }
}

export async function probeStorage(options = {}) {
  const spec = resolveStorageSpec(options);
  const database = await openDatabase(options);
  try {
    const info = await database.info();
    const row = await database.get('SELECT COUNT(*) AS n FROM memories');
    const episodes = await database.get('SELECT COUNT(*) AS n FROM episodes');
    return {
      driver: spec.driver,
      dialect: spec.dialect,
      target: spec.target,
      info,
      memories: Number(row?.n ?? 0),
      episodes: Number(episodes?.n ?? 0),
    };
  } finally {
    await database.close();
  }
}
