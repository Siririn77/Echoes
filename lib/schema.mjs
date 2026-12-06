export const SCHEMA_VERSION = 2;

const CORE_DDL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  project_id TEXT,
  session_id TEXT,
  kind TEXT NOT NULL DEFAULT 'fact',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  importance REAL NOT NULL DEFAULT 0.5,
  confidence REAL NOT NULL DEFAULT 0.8,
  status TEXT NOT NULL DEFAULT 'active',
  pinned INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  valid_from TEXT,
  valid_to TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  source_session TEXT,
  source_turn TEXT,
  source_path TEXT,
  key TEXT,
  trust TEXT NOT NULL DEFAULT 'agent',
  suspicious INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  injected_count INTEGER NOT NULL DEFAULT 0,
  expanded_count INTEGER NOT NULL DEFAULT 0,
  source_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_memories_scope_status ON memories(scope, status);
CREATE INDEX IF NOT EXISTS idx_memories_project_status ON memories(project_id, status);
CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(content_hash);
CREATE INDEX IF NOT EXISTS idx_memories_status_importance ON memories(status, importance DESC);

CREATE TABLE IF NOT EXISTS links (
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (src, dst, relation)
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id TEXT,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  actor TEXT,
  ts TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_memory ON events(memory_id, seq);

CREATE TABLE IF NOT EXISTS injections (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  reason TEXT NOT NULL,
  memory_ids TEXT NOT NULL DEFAULT '[]',
  bytes INTEGER NOT NULL DEFAULT 0,
  prompt_hash TEXT,
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  turn_id TEXT,
  project_id TEXT,
  cwd TEXT,
  user_prompt TEXT,
  response_text TEXT,
  transcript_path TEXT,
  stop_hook_active INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'raw',
  content_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_episodes_status_created ON episodes(status, created_at);
`;

const LATE_INDEX_DDL = `
CREATE INDEX IF NOT EXISTS idx_memories_key ON memories(scope, key);
CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories(status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_key_active
  ON memories(scope, key) WHERE key IS NOT NULL AND status = 'active';
`;

const FTS_WORD_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  title, body, tags,
  content='memories',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
  INSERT INTO memories_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;
`;

const FTS_TRIGRAM_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts_tri USING fts5(
  title, body,
  content='memories',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS memories_tri_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts_tri(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;

CREATE TRIGGER IF NOT EXISTS memories_tri_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts_tri(memories_fts_tri, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
END;

CREATE TRIGGER IF NOT EXISTS memories_tri_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts_tri(memories_fts_tri, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
  INSERT INTO memories_fts_tri(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
`;

const NEW_COLUMNS = [
  ['key', 'TEXT'],
  ['trust', "TEXT NOT NULL DEFAULT 'agent'"],
  ['suspicious', 'INTEGER NOT NULL DEFAULT 0'],
  ['expires_at', 'TEXT'],
  ['injected_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['expanded_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['source_agent', 'TEXT'],
];

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function ensureColumns(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(memories)').all().map((row) => row.name));
  for (const [name, definition] of NEW_COLUMNS) {
    if (!columns.has(name)) db.exec(`ALTER TABLE memories ADD COLUMN ${name} ${definition}`);
  }
}

export function applyMigrations(db) {
  db.exec(CORE_DDL);
  ensureColumns(db);
  db.exec(LATE_INDEX_DDL);

  const hadWordFts = tableExists(db, 'memories_fts');
  db.exec(FTS_WORD_DDL);
  if (!hadWordFts) {
    db.exec("INSERT INTO memories_fts(memories_fts) VALUES ('rebuild')");
  }

  const hadTrigramFts = tableExists(db, 'memories_fts_tri');
  db.exec(FTS_TRIGRAM_DDL);
  if (!hadTrigramFts) {
    db.exec("INSERT INTO memories_fts_tri(memories_fts_tri) VALUES ('rebuild')");
  }

  const row = db.prepare('PRAGMA user_version').get();
  const version = Number(row?.user_version ?? 0);
  if (version < SCHEMA_VERSION) {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('schema_version', String(SCHEMA_VERSION));
}
