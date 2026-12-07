export const SCHEMA_VERSION = 8;

const INT = {
  sqlite: 'INTEGER',
  postgres: 'INTEGER',
  mysql: 'INT',
};

const REAL = {
  sqlite: 'REAL',
  postgres: 'DOUBLE PRECISION',
  mysql: 'DOUBLE',
};

const STAMP = {
  sqlite: 'TEXT',
  postgres: 'TEXT',
  mysql: 'VARCHAR(40)',
};

function seqDefinition(dialect) {
  if (dialect === 'postgres') return 'seq BIGSERIAL PRIMARY KEY';
  if (dialect === 'mysql') return 'seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY';
  return 'seq INTEGER PRIMARY KEY AUTOINCREMENT';
}

function activeSlotDdl(dialect) {
  if (dialect !== 'mysql') return [];
  return [
    `active_slot_key VARCHAR(200) GENERATED ALWAYS AS (
      CASE WHEN slot_key IS NOT NULL AND status = 'active' THEN slot_key END
    ) STORED`,
    'UNIQUE KEY uq_memories_active_slot (scope, active_slot_key)',
  ];
}

// MariaDB 11.7+ reserves VECTOR for its native vector type, so an unquoted
// `vector TEXT` column fails to parse on a stock MariaDB 11.8 server. MySQL 8
// accepts the bare name, but one quoted form works on both.
export function vectorColumn(dialect) {
  return dialect === 'mysql' ? '`vector`' : 'vector';
}

export function tableStatements(dialect) {
  const int = INT[dialect] ?? INT.sqlite;
  const real = REAL[dialect] ?? REAL.sqlite;
  const stamp = STAMP[dialect] ?? STAMP.sqlite;
  const charset = dialect === 'mysql' ? ' DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci' : '';

  return [
    `CREATE TABLE IF NOT EXISTS meta (
      meta_key VARCHAR(128) PRIMARY KEY,
      meta_value TEXT NOT NULL
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS memories (
      id VARCHAR(64) PRIMARY KEY,
      scope VARCHAR(128) NOT NULL,
      project_id VARCHAR(64),
      session_id VARCHAR(128),
      kind VARCHAR(32) NOT NULL DEFAULT 'fact',
      title VARCHAR(512) NOT NULL,
      body TEXT NOT NULL,
      gist VARCHAR(512),
      owner VARCHAR(128) NOT NULL DEFAULT 'local',
      team_id VARCHAR(64),
      visibility VARCHAR(32) NOT NULL DEFAULT 'private',
      importance ${real} NOT NULL DEFAULT 0.5,
      confidence ${real} NOT NULL DEFAULT 0.8,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      pinned ${int} NOT NULL DEFAULT 0,
      tags TEXT NOT NULL,
      meta TEXT NOT NULL,
      content_hash VARCHAR(64) NOT NULL,
      valid_from ${stamp},
      valid_to ${stamp},
      created_at ${stamp} NOT NULL,
      updated_at ${stamp} NOT NULL,
      last_used_at ${stamp},
      use_count ${int} NOT NULL DEFAULT 0,
      source_session VARCHAR(128),
      source_turn VARCHAR(128),
      source_path VARCHAR(1024),
      slot_key VARCHAR(200),
      trust VARCHAR(32) NOT NULL DEFAULT 'agent',
      suspicious ${int} NOT NULL DEFAULT 0,
      expires_at ${stamp},
      injected_count ${int} NOT NULL DEFAULT 0,
      expanded_count ${int} NOT NULL DEFAULT 0,
      protected ${int} NOT NULL DEFAULT 0,
      success_count ${int} NOT NULL DEFAULT 0,
      failure_count ${int} NOT NULL DEFAULT 0,
      last_outcome_at ${stamp},
      source_agent VARCHAR(128)${activeSlotDdl(dialect).length ? `,\n      ${activeSlotDdl(dialect).join(',\n      ')}` : ''}
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS links (
      src VARCHAR(64) NOT NULL,
      dst VARCHAR(64) NOT NULL,
      relation VARCHAR(32) NOT NULL,
      created_at ${stamp} NOT NULL,
      PRIMARY KEY (src, dst, relation)
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS link_meta (
      src VARCHAR(64) NOT NULL,
      dst VARCHAR(64) NOT NULL,
      relation VARCHAR(32) NOT NULL,
      origin VARCHAR(16) NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.6,
      note TEXT,
      created_by VARCHAR(64),
      decided_by VARCHAR(64),
      decided_at ${stamp},
      created_at ${stamp} NOT NULL,
      PRIMARY KEY (src, dst, relation)
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS events (
      ${seqDefinition(dialect)},
      memory_id VARCHAR(64),
      action VARCHAR(64) NOT NULL,
      before_json TEXT,
      after_json TEXT,
      actor VARCHAR(64),
      ts ${stamp} NOT NULL
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS injections (
      ${seqDefinition(dialect)},
      session_id VARCHAR(128),
      reason VARCHAR(32) NOT NULL,
      memory_ids TEXT NOT NULL,
      bytes ${int} NOT NULL DEFAULT 0,
      prompt_hash VARCHAR(64),
      ts ${stamp} NOT NULL
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS embeddings (
      memory_id VARCHAR(64) NOT NULL,
      model VARCHAR(128) NOT NULL,
      dim ${int} NOT NULL,
      ${vectorColumn(dialect)} TEXT NOT NULL,
      content_hash VARCHAR(64) NOT NULL,
      updated_at ${stamp} NOT NULL,
      PRIMARY KEY (memory_id, model)
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS embedding_chunks (
      memory_id VARCHAR(64) NOT NULL,
      model VARCHAR(128) NOT NULL,
      chunk_index ${int} NOT NULL,
      start_offset ${int} NOT NULL,
      end_offset ${int} NOT NULL,
      dim ${int} NOT NULL,
      ${vectorColumn(dialect)} TEXT NOT NULL,
      content_hash VARCHAR(64) NOT NULL,
      updated_at ${stamp} NOT NULL,
      PRIMARY KEY (memory_id, model, chunk_index)
    )${charset}`,
    `CREATE TABLE IF NOT EXISTS episodes (
      id VARCHAR(64) PRIMARY KEY,
      session_id VARCHAR(128),
      turn_id VARCHAR(128),
      project_id VARCHAR(64),
      cwd VARCHAR(1024),
      user_prompt TEXT,
      response_text TEXT,
      transcript_path VARCHAR(2048),
      stop_hook_active ${int} NOT NULL DEFAULT 0,
      status VARCHAR(32) NOT NULL DEFAULT 'raw',
      content_hash VARCHAR(64),
      created_at ${stamp} NOT NULL
    )${charset}`,
  ];
}

export function indexStatements(dialect) {
  const statements = [
    'CREATE INDEX IF NOT EXISTS idx_memories_scope_status ON memories(scope, status)',
    'CREATE INDEX IF NOT EXISTS idx_memories_project_status ON memories(project_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(content_hash)',
    'CREATE INDEX IF NOT EXISTS idx_memories_status_importance ON memories(status, importance)',
    'CREATE INDEX IF NOT EXISTS idx_memories_slot ON memories(scope, slot_key)',
    'CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories(status, expires_at)',
    'CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst, relation)',
    'CREATE INDEX IF NOT EXISTS idx_link_meta_origin ON link_meta(origin)',
    'CREATE INDEX IF NOT EXISTS idx_memories_team ON memories(team_id, visibility)',
    'CREATE INDEX IF NOT EXISTS idx_events_memory ON events(memory_id, seq)',
    'CREATE INDEX IF NOT EXISTS idx_episodes_status_created ON episodes(status, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_embeddings_model ON embeddings(model)',
    'CREATE INDEX IF NOT EXISTS idx_embedding_chunks_model ON embedding_chunks(model)',
  ];
  if (dialect === 'mysql') {
    return statements.map((sql) => sql.replace('CREATE INDEX IF NOT EXISTS', 'CREATE INDEX'));
  }
  return statements;
}

export function partialUniqueStatement(dialect) {
  if (dialect === 'mysql') return null;
  return `CREATE UNIQUE INDEX IF NOT EXISTS uq_memories_active_slot
    ON memories(scope, slot_key)
    WHERE slot_key IS NOT NULL AND status = 'active'`;
}

export const FTS_STATEMENTS = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
    title, body, tags,
    content='memories',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2'
  )`,
  `CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
  END`,
  `CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
  END`,
  `CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
    INSERT INTO memories_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
  END`,
];

// Триграммы стоят дорого: индекс растёт от длины текста, а не от числа
// записей (замер: 4.5× текста, 816 МБ на 16 тыс. стенограмм). Поэтому в
// индекс попадает только короткое тело — длинная запись ищется словами.
export const TRIGRAM_BODY_LIMIT = 600;

const triBody = (alias) => `CASE WHEN LENGTH(${alias}.body) <= ${TRIGRAM_BODY_LIMIT} THEN ${alias}.body ELSE '' END`;

export const FTS_TRIGRAM_STATEMENTS = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts_tri USING fts5(
    title, body,
    content='',
    contentless_delete=1,
    tokenize='trigram'
  )`,
  `CREATE TRIGGER IF NOT EXISTS memories_tri_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts_tri(rowid, title, body) VALUES (new.rowid, new.title, ${triBody('new')});
  END`,
  `CREATE TRIGGER IF NOT EXISTS memories_tri_ad AFTER DELETE ON memories BEGIN
    DELETE FROM memories_fts_tri WHERE rowid = old.rowid;
  END`,
  `CREATE TRIGGER IF NOT EXISTS memories_tri_au AFTER UPDATE ON memories BEGIN
    DELETE FROM memories_fts_tri WHERE rowid = old.rowid;
    INSERT INTO memories_fts_tri(rowid, title, body) VALUES (new.rowid, new.title, ${triBody('new')});
  END`,
];

export const MEMORY_COLUMNS = [
  ['gist', 'TEXT'],
  ['owner', "VARCHAR(128) NOT NULL DEFAULT 'local'"],
  ['team_id', 'VARCHAR(64)'],
  ['visibility', "VARCHAR(32) NOT NULL DEFAULT 'private'"],
  ['slot_key', 'VARCHAR(200)'],
  ['trust', "VARCHAR(32) NOT NULL DEFAULT 'agent'"],
  ['suspicious', 'INTEGER NOT NULL DEFAULT 0'],
  ['expires_at', 'TEXT'],
  ['injected_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['expanded_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['protected', 'INTEGER NOT NULL DEFAULT 0'],
  ['success_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['failure_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_outcome_at', 'TEXT'],
  ['source_agent', 'VARCHAR(128)'],
];

export function metaUpsertStatement(dialect) {
  if (dialect === 'mysql') {
    return 'INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE meta_value = VALUES(meta_value)';
  }
  return 'INSERT INTO meta(meta_key, meta_value) VALUES (?, ?) ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value';
}
