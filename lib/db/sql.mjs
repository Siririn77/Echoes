const DUPLICATE_CODES = {
  postgres: new Set(['42P07', '42710', '42701', '23505']),
  mysql: new Set([1050, 1061, 1060, 1062, 1091]),
  libsql: new Set(['SQLITE_CONSTRAINT', 'SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY']),
};

const UNSUPPORTED_CODES = new Set(['0A000', '42883']);

export function convertPlaceholders(sql) {
  let out = '';
  let index = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let position = 0; position < sql.length; position += 1) {
    const char = sql[position];
    const next = sql[position + 1];

    if (inLineComment) {
      out += char;
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      out += char;
      if (char === '*' && next === '/') {
        out += next;
        position += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      out += char;
      if (char === "'" && next === "'") {
        out += next;
        position += 1;
      } else if (char === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      out += char;
      if (char === '"' && next === '"') {
        out += next;
        position += 1;
      } else if (char === '"') {
        inDouble = false;
      }
      continue;
    }

    if (char === '-' && next === '-') {
      out += char + next;
      position += 1;
      inLineComment = true;
      continue;
    }
    if (char === '/' && next === '*') {
      out += char + next;
      position += 1;
      inBlockComment = true;
      continue;
    }
    if (char === "'") {
      inSingle = true;
      out += char;
      continue;
    }
    if (char === '"') {
      inDouble = true;
      out += char;
      continue;
    }
    if (char === '?') {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += char;
  }
  return out;
}

export function splitStatements(sql) {
  const statements = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag = null;

  for (let position = 0; position < sql.length; position += 1) {
    const char = sql[position];
    const next = sql[position + 1];

    if (dollarTag) {
      current += char;
      if (sql.startsWith(dollarTag, position)) {
        current += dollarTag.slice(1);
        position += dollarTag.length - 1;
        dollarTag = null;
      }
      continue;
    }
    if (inLineComment) {
      current += char;
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      current += char;
      if (char === '*' && next === '/') {
        current += next;
        position += 1;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      current += char;
      if (char === "'" && next === "'") {
        current += next;
        position += 1;
      } else if (char === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += char;
      if (char === '"' && next === '"') {
        current += next;
        position += 1;
      } else if (char === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      current += char;
      if (char === '`' && next === '`') {
        current += next;
        position += 1;
      } else if (char === '`') {
        inBacktick = false;
      }
      continue;
    }

    if (char === '-' && next === '-') {
      current += char + next;
      position += 1;
      inLineComment = true;
      continue;
    }
    if (char === '/' && next === '*') {
      current += char + next;
      position += 1;
      inBlockComment = true;
      continue;
    }
    if (char === "'") {
      inSingle = true;
      current += char;
      continue;
    }
    if (char === '"') {
      inDouble = true;
      current += char;
      continue;
    }
    if (char === '`') {
      inBacktick = true;
      current += char;
      continue;
    }
    if (char === '$') {
      const match = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(position));
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        position += dollarTag.length - 1;
        continue;
      }
    }
    if (char === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

export function scalarMax(dialect) {
  return dialect === 'sqlite' ? 'MAX' : 'GREATEST';
}

export function metaUpsertSql(dialect) {
  if (dialect === 'mysql') {
    return 'INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)';
  }
  return 'INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value';
}

export function insertIgnoreSql(dialect, table, columns) {
  const list = columns.join(', ');
  const marks = columns.map(() => '?').join(', ');
  if (dialect === 'mysql') {
    return `INSERT IGNORE INTO ${table}(${list}) VALUES (${marks})`;
  }
  if (dialect === 'postgres') {
    return `INSERT INTO ${table}(${list}) VALUES (${marks}) ON CONFLICT DO NOTHING`;
  }
  return `INSERT INTO ${table}(${list}) VALUES (${marks}) ON CONFLICT DO NOTHING`;
}

export function isDuplicateError(error) {
  if (!error) return false;
  if (error.code === 'SQLITE_ERROR' && /already exists|duplicate/i.test(error.message || '')) return true;
  for (const codes of Object.values(DUPLICATE_CODES)) {
    if (error.code && codes.has(error.code)) return true;
    if (error.errno && codes.has(error.errno)) return true;
  }
  return /already exists|duplicate (column|key|entry)|Duplicate entry/i.test(error.message || '');
}

export function isMissingError(error) {
  if (!error) return false;
  return error.code === '42P01' || error.code === '42703'
    || error.errno === 1146 || error.errno === 1054
    || /no such table|no such column/i.test(error.message || '');
}

export function isUnsupportedFeature(error) {
  if (!error) return false;
  const code = String(error.code ?? error.errno ?? '');
  if (UNSUPPORTED_CODES.has(code)) return true;
  const message = String(error.message || error);
  return /not (?:supported|implemented)|unsupported|unimplemented|no such module|unknown function|advisory lock/i.test(message);
}

export function escapeLike(value, escape = '!') {
  const source = escape === '!' ? /[!%_]/g : new RegExp(`[${escape}%_]`, 'g');
  const prefix = escape === '!' ? '!' : `\\${escape}`;
  return String(value).replace(source, (char) => `${prefix}${char}`);
}
