use crate::Result;
use rusqlite::{Connection, OptionalExtension};

pub const SCHEMA_VERSION: u32 = 10;
const TABLES: &str = r#"
CREATE TABLE IF NOT EXISTS meta (meta_key VARCHAR(128) PRIMARY KEY, meta_value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories (
 id VARCHAR(64) PRIMARY KEY, scope VARCHAR(128) NOT NULL, project_id VARCHAR(64), session_id VARCHAR(128),
 kind VARCHAR(32) NOT NULL DEFAULT 'fact', title VARCHAR(512) NOT NULL, body TEXT NOT NULL, gist VARCHAR(512),
 owner VARCHAR(128) NOT NULL DEFAULT 'local', team_id VARCHAR(64), visibility VARCHAR(32) NOT NULL DEFAULT 'private',
 importance REAL NOT NULL DEFAULT 0.5, confidence REAL NOT NULL DEFAULT 0.8, status VARCHAR(32) NOT NULL DEFAULT 'active',
 pinned INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL, meta TEXT NOT NULL, content_hash VARCHAR(64) NOT NULL,
 valid_from TEXT, valid_to TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT,
 use_count INTEGER NOT NULL DEFAULT 0, source_session VARCHAR(128), source_turn VARCHAR(128), source_path VARCHAR(1024),
 slot_key VARCHAR(200), trust VARCHAR(32) NOT NULL DEFAULT 'agent', suspicious INTEGER NOT NULL DEFAULT 0,
 expires_at TEXT, injected_count INTEGER NOT NULL DEFAULT 0, expanded_count INTEGER NOT NULL DEFAULT 0,
 protected INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0, failure_count INTEGER NOT NULL DEFAULT 0,
 last_outcome_at TEXT, source_agent VARCHAR(128)
);
CREATE TABLE IF NOT EXISTS links (src VARCHAR(64) NOT NULL, dst VARCHAR(64) NOT NULL, relation VARCHAR(32) NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(src,dst,relation));
CREATE TABLE IF NOT EXISTS link_meta (src VARCHAR(64) NOT NULL, dst VARCHAR(64) NOT NULL, relation VARCHAR(32) NOT NULL, origin VARCHAR(16) NOT NULL, confidence REAL NOT NULL DEFAULT 0.6, note TEXT, created_by VARCHAR(64), decided_by VARCHAR(64), decided_at TEXT, created_at TEXT NOT NULL, PRIMARY KEY(src,dst,relation));
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, memory_id VARCHAR(64), action VARCHAR(64) NOT NULL, before_json TEXT, after_json TEXT, actor VARCHAR(64), ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS injections (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id VARCHAR(128), reason VARCHAR(32) NOT NULL, memory_ids TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, prompt_hash VARCHAR(64), ts TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS embeddings (memory_id VARCHAR(64) NOT NULL, model VARCHAR(128) NOT NULL, dim INTEGER NOT NULL, vector TEXT NOT NULL, content_hash VARCHAR(64) NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(memory_id,model));
CREATE TABLE IF NOT EXISTS embedding_chunks (memory_id VARCHAR(64) NOT NULL, model VARCHAR(128) NOT NULL, chunk_index INTEGER NOT NULL, start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, dim INTEGER NOT NULL, vector TEXT NOT NULL, content_hash VARCHAR(64) NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(memory_id,model,chunk_index));
CREATE TABLE IF NOT EXISTS episodes (id VARCHAR(64) PRIMARY KEY, session_id VARCHAR(128), turn_id VARCHAR(128), project_id VARCHAR(64), cwd VARCHAR(1024), user_prompt TEXT, response_text TEXT, transcript_path VARCHAR(2048), stop_hook_active INTEGER NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL DEFAULT 'raw', content_hash VARCHAR(64), created_at TEXT NOT NULL);
"#;
const INDEXES: &str = r#"
CREATE INDEX IF NOT EXISTS idx_memories_scope_status ON memories(scope,status);
CREATE INDEX IF NOT EXISTS idx_memories_project_status ON memories(project_id,status);
CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(content_hash);
CREATE INDEX IF NOT EXISTS idx_memories_status_importance ON memories(status,importance);
CREATE INDEX IF NOT EXISTS idx_memories_tier_status ON memories(tier,status);
CREATE INDEX IF NOT EXISTS idx_memories_slot ON memories(scope,slot_key);
CREATE INDEX IF NOT EXISTS idx_memories_expires ON memories(status,expires_at);
CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst,relation);
CREATE INDEX IF NOT EXISTS idx_link_meta_origin ON link_meta(origin);
CREATE INDEX IF NOT EXISTS idx_memories_team ON memories(team_id,visibility);
CREATE INDEX IF NOT EXISTS idx_events_memory ON events(memory_id,seq);
CREATE INDEX IF NOT EXISTS idx_episodes_status_created ON episodes(status,created_at);
CREATE INDEX IF NOT EXISTS idx_embeddings_model ON embeddings(model);
CREATE INDEX IF NOT EXISTS idx_embedding_chunks_model ON embedding_chunks(model);
CREATE UNIQUE INDEX IF NOT EXISTS uq_memories_active_slot ON memories(scope,slot_key) WHERE slot_key IS NOT NULL AND status = 'active';
"#;
const FTS: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(title,body,tags,content='memories',content_rowid='rowid',tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts(rowid,title,body,tags) VALUES(new.rowid,new.title,new.body,new.tags); END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,title,body,tags) VALUES('delete',old.rowid,old.title,old.body,old.tags); END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN INSERT INTO memories_fts(memories_fts,rowid,title,body,tags) VALUES('delete',old.rowid,old.title,old.body,old.tags); INSERT INTO memories_fts(rowid,title,body,tags) VALUES(new.rowid,new.title,new.body,new.tags); END;
"#;
const TRIGRAM: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts_tri USING fts5(title,body,content='',contentless_delete=1,tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS memories_tri_ai AFTER INSERT ON memories BEGIN INSERT INTO memories_fts_tri(rowid,title,body) VALUES(new.rowid,new.title,new.body); END;
CREATE TRIGGER IF NOT EXISTS memories_tri_ad AFTER DELETE ON memories BEGIN DELETE FROM memories_fts_tri WHERE rowid=old.rowid; END;
CREATE TRIGGER IF NOT EXISTS memories_tri_au AFTER UPDATE ON memories BEGIN DELETE FROM memories_fts_tri WHERE rowid=old.rowid; INSERT INTO memories_fts_tri(rowid,title,body) VALUES(new.rowid,new.title,new.body); END;
"#;
const MEMORY_COLUMNS: &[(&str, &str)] = &[
    ("tier", "INTEGER NOT NULL DEFAULT 2"),
    ("gist", "TEXT"),
    ("owner", "VARCHAR(128) NOT NULL DEFAULT 'local'"),
    ("team_id", "VARCHAR(64)"),
    ("visibility", "VARCHAR(32) NOT NULL DEFAULT 'private'"),
    ("slot_key", "VARCHAR(200)"),
    ("trust", "VARCHAR(32) NOT NULL DEFAULT 'agent'"),
    ("suspicious", "INTEGER NOT NULL DEFAULT 0"),
    ("expires_at", "TEXT"),
    ("injected_count", "INTEGER NOT NULL DEFAULT 0"),
    ("expanded_count", "INTEGER NOT NULL DEFAULT 0"),
    ("protected", "INTEGER NOT NULL DEFAULT 0"),
    ("success_count", "INTEGER NOT NULL DEFAULT 0"),
    ("failure_count", "INTEGER NOT NULL DEFAULT 0"),
    ("last_outcome_at", "TEXT"),
    ("source_agent", "VARCHAR(128)"),
];
fn table_exists(conn: &Connection, name: &str) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1",
            [name],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}
fn columns(conn: &Connection, table: &str) -> Result<Vec<String>> {
    let mut statement = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    Ok(statement
        .query_map([], |row| row.get(1))?
        .collect::<std::result::Result<Vec<_>, _>>()?)
}
pub fn apply_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;")?;
    conn.execute_batch(TABLES)?;
    let meta_columns = columns(conn, "meta")?;
    if meta_columns.iter().any(|c| c == "key") && !meta_columns.iter().any(|c| c == "meta_key") {
        conn.execute_batch("ALTER TABLE meta RENAME COLUMN \"key\" TO meta_key")?;
    }
    if meta_columns.iter().any(|c| c == "value") && !meta_columns.iter().any(|c| c == "meta_value")
    {
        conn.execute_batch("ALTER TABLE meta RENAME COLUMN \"value\" TO meta_value")?;
    }
    let memory_columns = columns(conn, "memories")?;
    for (name, definition) in MEMORY_COLUMNS {
        if !memory_columns.iter().any(|column| column == name) {
            // Two processes can open the same fresh copy at once (a hook and a backfill,
            // say). Both read the old column list, one adds the column, the other used to
            // die with "duplicate column name". Losing that race is not an error: the
            // column exists either way.
            if let Err(error) = conn.execute_batch(&format!(
                "ALTER TABLE memories ADD COLUMN {name} {definition}"
            )) {
                let duplicated = error.to_string().contains("duplicate column name");
                if !duplicated {
                    return Err(error.into());
                }
            }
        }
    }
    if memory_columns.iter().any(|column| column == "key") {
        conn.execute_batch("UPDATE memories SET slot_key=\"key\" WHERE slot_key IS NULL AND \"key\" IS NOT NULL; DROP INDEX IF EXISTS idx_memories_key_active; DROP INDEX IF EXISTS idx_memories_key;")?;
    }
    // One-time backfill: a pinned memory was the old way of saying "always in the prompt".
    let backfilled: Option<String> = conn
        .query_row(
            "SELECT meta_value FROM meta WHERE meta_key='tier_backfilled'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if backfilled.is_none() {
        conn.execute_batch("UPDATE memories SET tier=1 WHERE pinned=1")?;
        conn.execute(
            "INSERT INTO meta(meta_key,meta_value) VALUES('tier_backfilled','1') ON CONFLICT(meta_key) DO NOTHING",
            [],
        )?;
    }
    conn.execute_batch(INDEXES)?;
    let had_fts = table_exists(conn, "memories_fts")?;
    conn.execute_batch(FTS)?;
    if !had_fts {
        conn.execute_batch("INSERT INTO memories_fts(memories_fts) VALUES('rebuild')")?;
    }
    let old_tri: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='memories_fts_tri'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if old_tri
        .as_deref()
        .is_some_and(|sql| !(sql.contains("content=''") && sql.contains("contentless_delete")))
    {
        conn.execute_batch("DROP TABLE IF EXISTS memories_fts_tri; DROP TRIGGER IF EXISTS memories_tri_ai; DROP TRIGGER IF EXISTS memories_tri_ad; DROP TRIGGER IF EXISTS memories_tri_au;")?;
    }
    // Version 10 indexes every body, not just the short ones: the 600-char cap was why a
    // question about a long entry could not be answered at all.
    let old_tri_trigger: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='memories_tri_ai'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if old_tri_trigger
        .as_deref()
        .is_some_and(|sql| sql.contains("600"))
    {
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS memories_tri_ai; DROP TRIGGER IF EXISTS memories_tri_ad; DROP TRIGGER IF EXISTS memories_tri_au; DROP TABLE IF EXISTS memories_fts_tri;",
        )?;
    }
    let had_tri = table_exists(conn, "memories_fts_tri")?;
    conn.execute_batch(TRIGRAM)?;
    if !had_tri {
        conn.execute_batch(
            "INSERT INTO memories_fts_tri(rowid,title,body) SELECT rowid,title,body FROM memories",
        )?;
    }
    conn.execute_batch(&format!("PRAGMA user_version={SCHEMA_VERSION}"))?;
    conn.execute("INSERT INTO meta(meta_key,meta_value) VALUES('schema_version',?1) ON CONFLICT(meta_key) DO UPDATE SET meta_value=excluded.meta_value",[SCHEMA_VERSION.to_string()])?;
    Ok(())
}
