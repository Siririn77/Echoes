use crate::{Database, Result};
use echoes_domain::{content_hash, new_episode_id, now_iso};
use rusqlite::params;
use serde_json::{Value, json};

#[derive(Debug, Default)]
pub struct AddEpisode {
    pub session_id: Option<String>,
    pub turn_id: Option<String>,
    pub project_id: Option<String>,
    pub cwd: Option<String>,
    pub user_prompt: String,
    pub response_text: String,
    pub transcript_path: Option<String>,
    pub stop_hook_active: bool,
}

impl Database {
    /// Raw session episodes are captured in full and distilled later. Empty
    /// turns and exact repeats inside one session are skipped.
    pub fn add_episode(&self, input: AddEpisode) -> Result<Option<String>> {
        if input.user_prompt.trim().is_empty() && input.response_text.trim().is_empty() {
            return Ok(None);
        }
        let hash = content_hash(&input.user_prompt, &input.response_text);
        let duplicate = self
            .connection()
            .query_row(
                "SELECT id FROM episodes WHERE content_hash=?1 AND session_id IS ?2",
                params![hash, input.session_id],
                |row| row.get::<_, String>(0),
            )
            .ok();
        if duplicate.is_some() {
            return Ok(None);
        }
        let id = new_episode_id();
        self.connection().execute(
            "INSERT INTO episodes(id,session_id,turn_id,project_id,cwd,user_prompt,response_text,transcript_path,stop_hook_active,status,content_hash,created_at) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'raw',?10,?11)",
            params![
                id,
                input.session_id,
                input.turn_id,
                input.project_id,
                input.cwd,
                input.user_prompt,
                input.response_text,
                input.transcript_path,
                i64::from(input.stop_hook_active),
                hash,
                now_iso()
            ],
        )?;
        Ok(Some(id))
    }

    pub fn list_episodes(&self, status: Option<&str>, limit: usize) -> Result<Vec<Value>> {
        let mut statement = self.connection().prepare(
            "SELECT id,session_id,project_id,cwd,user_prompt,response_text,status,created_at \
             FROM episodes WHERE (?1 IS NULL OR status=?1) ORDER BY created_at DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![status, limit as i64], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "sessionId": row.get::<_, Option<String>>(1)?,
                "projectId": row.get::<_, Option<String>>(2)?,
                "cwd": row.get::<_, Option<String>>(3)?,
                "userPrompt": row.get::<_, Option<String>>(4)?,
                "responseText": row.get::<_, Option<String>>(5)?,
                "status": row.get::<_, String>(6)?,
                "createdAt": row.get::<_, String>(7)?,
            }))
        })?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }

    /// Marking an episode distilled keeps the raw row so the source stays auditable.
    pub fn mark_episodes_distilled(&self, ids: &[String]) -> Result<usize> {
        let mut changed = 0;
        for id in ids {
            changed += self.connection().execute(
                "UPDATE episodes SET status='distilled' WHERE id=?1 AND status<>'distilled'",
                [id],
            )?;
        }
        Ok(changed)
    }

    pub fn episode_count(&self, status: Option<&str>) -> Result<i64> {
        let count = self.connection().query_row(
            "SELECT COUNT(*) FROM episodes WHERE (?1 IS NULL OR status=?1)",
            [status],
            |row| row.get(0),
        )?;
        Ok(count)
    }
}
