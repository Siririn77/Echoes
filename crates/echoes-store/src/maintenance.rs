use crate::{Database, Result};
use echoes_domain::{has_negation, now_iso, text_similarity};
use rusqlite::params;
use serde_json::json;

impl Database {
    /// Near-duplicate consolidation inside one scope. The oldest row survives;
    /// every later duplicate is archived and linked to it with `supersedes`.
    /// `dry_run` reports what would happen without writing.
    pub fn consolidate(&self, dry_run: bool, threshold: f64) -> Result<(usize, usize)> {
        let threshold = threshold.clamp(0.5, 1.0);
        let mut statement = self.connection().prepare(
            "SELECT id,scope,title,body FROM memories \
             WHERE status='active' AND slot_key IS NULL ORDER BY created_at ASC LIMIT 500",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .filter_map(std::result::Result::ok)
            .collect::<Vec<_>>();
        let mut keepers: Vec<(String, String, String, String)> = vec![];
        let mut merged = 0usize;
        let mut removed = 0usize;
        let now = now_iso();
        for (id, scope, title, body) in rows {
            let duplicate = keepers
                .iter()
                .find(|(_, keeper_scope, keeper_title, keeper_body)| {
                    keeper_scope == &scope
                        && has_negation(&body) == has_negation(keeper_body)
                        && text_similarity(&body, keeper_title, keeper_body) >= threshold
                })
                .map(|(keeper_id, _, _, _)| keeper_id.clone());
            if let Some(keeper_id) = duplicate {
                merged += 1;
                removed += 1;
                if !dry_run {
                    self.connection().execute(
                        "UPDATE memories SET status='archived', updated_at=?2 WHERE id=?1",
                        params![id, now],
                    )?;
                    self.connection().execute(
                        "INSERT OR IGNORE INTO links(src,dst,relation,created_at) VALUES(?1,?2,'supersedes',?3)",
                        params![keeper_id, id, now],
                    )?;
                    self.connection().execute(
                        "INSERT INTO events(memory_id,action,before_json,after_json,actor,ts) VALUES(?1,'consolidate',?2,?3,'system',?4)",
                        params![
                            id,
                            json!({"status":"active"}).to_string(),
                            json!({"status":"archived","supersededBy":keeper_id}).to_string(),
                            now
                        ],
                    )?;
                }
            } else {
                keepers.push((id, scope, title, body));
            }
        }
        Ok((merged, removed))
    }

    /// Copy the live database into a new file. The target must not exist.
    pub fn backup_to(&self, path: &std::path::Path) -> Result<()> {
        let target = path.to_string_lossy().to_string();
        self.connection().execute("VACUUM INTO ?1", [target])?;
        Ok(())
    }

    /// Drop audit, injection and episode rows past their retention windows.
    pub fn prune(
        &self,
        events_before: &str,
        injections_before: &str,
        episodes_before: &str,
    ) -> Result<(usize, usize, usize)> {
        let events = self
            .connection()
            .execute("DELETE FROM events WHERE ts<?1", [events_before])?;
        let injections = self
            .connection()
            .execute("DELETE FROM injections WHERE ts<?1", [injections_before])?;
        let episodes = self.connection().execute(
            "DELETE FROM episodes WHERE created_at<?1 AND status<>'raw'",
            [episodes_before],
        )?;
        Ok((events, injections, episodes))
    }

    /// Archive rows whose expiry or retention window has passed.
    pub fn expire_memories(&self, now: &str) -> Result<usize> {
        let changed = self.connection().execute(
            "UPDATE memories SET status='expired', updated_at=?1 WHERE status='active' AND expires_at IS NOT NULL AND expires_at<=?1",
            [now],
        )?;
        Ok(changed)
    }
}
