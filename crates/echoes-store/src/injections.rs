use crate::{Database, Result};
use echoes_domain::now_iso;
use rusqlite::params;
use serde_json::{Value, json};

impl Database {
    /// Every context block that reached a model is recorded, so the efficiency
    /// report and the "already shown" dedupe have evidence rather than guesses.
    pub fn record_injection(
        &self,
        session_id: Option<&str>,
        reason: &str,
        memory_ids: &[String],
        bytes: usize,
        prompt_hash: Option<&str>,
    ) -> Result<()> {
        self.connection().execute(
            "INSERT INTO injections(session_id,reason,memory_ids,bytes,prompt_hash,ts) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                session_id,
                reason,
                memory_ids.join(","),
                bytes as i64,
                prompt_hash,
                now_iso()
            ],
        )?;
        Ok(())
    }

    pub fn list_injections(&self, limit: usize) -> Result<Vec<Value>> {
        let mut statement = self.connection().prepare(
            "SELECT seq,session_id,reason,memory_ids,bytes,prompt_hash,ts FROM injections ORDER BY seq DESC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit as i64], |row| {
            Ok(json!({
                "seq": row.get::<_, i64>(0)?,
                "sessionId": row.get::<_, Option<String>>(1)?,
                "reason": row.get::<_, String>(2)?,
                "memoryIds": row.get::<_, String>(3)?
                    .split(',')
                    .filter(|id| !id.is_empty())
                    .collect::<Vec<_>>(),
                "bytes": row.get::<_, i64>(4)?,
                "promptHash": row.get::<_, Option<String>>(5)?,
                "ts": row.get::<_, String>(6)?,
            }))
        })?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }

    pub fn injection_count(&self) -> Result<i64> {
        let count = self
            .connection()
            .query_row("SELECT COUNT(*) FROM injections", [], |row| row.get(0))?;
        Ok(count)
    }

    pub fn injected_ids_since(
        &self,
        session_id: Option<&str>,
        reason: &str,
    ) -> Result<Vec<String>> {
        let mut statement = self
            .connection()
            .prepare("SELECT memory_ids FROM injections WHERE reason=?1 AND session_id IS ?2")?;
        let rows =
            statement.query_map(params![reason, session_id], |row| row.get::<_, String>(0))?;
        let mut ids = vec![];
        for row in rows.filter_map(std::result::Result::ok) {
            ids.extend(
                row.split(',')
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned),
            );
        }
        Ok(ids)
    }
}
