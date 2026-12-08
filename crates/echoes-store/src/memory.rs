use crate::{Result, StoreError, apply_schema};
use echoes_domain::{
    Memory, MemoryKind, TIER1_BODY_MAX_CHARS, TIER1_LIMIT, TIER2_BODY_MAX_CHARS,
    TIER2_GIST_MAX_CHARS, TIER2_LIMIT, Visibility, content_hash, derive_gist, detect_suspicious,
    new_memory_id, normalize_title, now_iso, redact_secrets, resolve_scope,
};
use rusqlite::{Connection, OptionalExtension, Row, named_params, params};
use std::path::Path;

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut = text
        .chars()
        .take(limit.saturating_sub(1))
        .collect::<String>();
    format!("{}…", cut.trim_end())
}
fn tier_count(conn: &Connection, tier: u8) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM memories WHERE status='active' AND tier=?1 \
         AND (slot_key IS NULL OR (slot_key NOT IN ('project.map','session.handoff') \
         AND slot_key NOT LIKE 'session.handoff.%'))",
        [tier],
        |row| row.get(0),
    )?)
}
fn ensure_tier_capacity(conn: &Connection, tier: u8) -> Result<()> {
    let limit = if tier == 1 { TIER1_LIMIT } else { TIER2_LIMIT };
    if tier_count(conn, tier)? >= limit as i64 {
        return Err(StoreError::Domain(format!(
            "tier {tier} is at its limit of {limit} memories; move or delete one first"
        )));
    }
    Ok(())
}
fn gist_for(tier: u8, gist: Option<String>) -> Option<String> {
    if tier == 2 {
        gist.map(|value| truncate_chars(&value, TIER2_GIST_MAX_CHARS))
    } else {
        gist
    }
}
#[derive(Debug)]
pub struct Database {
    conn: Connection,
    file: String,
}
#[derive(Debug, Clone)]
pub struct AddMemory {
    pub scope: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub kind: MemoryKind,
    pub title: String,
    pub body: String,
    pub gist: Option<String>,
    pub owner: String,
    pub team_id: Option<String>,
    pub visibility: Visibility,
    pub importance: f64,
    pub confidence: f64,
    pub pinned: bool,
    pub tier: u8,
    pub tags: Vec<String>,
    pub meta: serde_json::Value,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    pub source_session: Option<String>,
    pub source_turn: Option<String>,
    pub source_path: Option<String>,
    pub source_agent: Option<String>,
    pub slot_key: Option<String>,
    pub trust: String,
    pub suspicious: bool,
    pub expires_at: Option<String>,
    pub protected: Option<bool>,
    pub actor: String,
}
impl Default for AddMemory {
    fn default() -> Self {
        Self {
            scope: "project".into(),
            project_id: None,
            session_id: None,
            kind: MemoryKind::Fact,
            title: String::new(),
            body: String::new(),
            gist: None,
            owner: "local".into(),
            team_id: None,
            visibility: Visibility::Private,
            importance: 0.5,
            confidence: 0.8,
            pinned: false,
            tier: 2,
            tags: vec![],
            meta: serde_json::json!({}),
            valid_from: None,
            valid_to: None,
            source_session: None,
            source_turn: None,
            source_path: None,
            source_agent: None,
            slot_key: None,
            trust: "agent".into(),
            suspicious: false,
            expires_at: None,
            protected: None,
            actor: "agent".into(),
        }
    }
}
impl Database {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        let file = path.as_ref().to_string_lossy().into_owned();
        let conn = if file == ":memory:" {
            Connection::open_in_memory()?
        } else {
            if let Some(parent) = path.as_ref().parent() {
                std::fs::create_dir_all(parent)?;
            }
            Connection::open(path)?
        };
        apply_schema(&conn)?;
        #[cfg(unix)]
        if file != ":memory:" {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        }
        Ok(Self { conn, file })
    }
    pub fn connection(&self) -> &Connection {
        &self.conn
    }
    pub fn file(&self) -> &str {
        &self.file
    }
    pub fn schema_version(&self) -> Result<u32> {
        Ok(self
            .conn
            .query_row(
                "SELECT meta_value FROM meta WHERE meta_key='schema_version'",
                [],
                |row| row.get::<_, String>(0),
            )?
            .parse()
            .unwrap_or(0))
    }
    pub fn user_version(&self) -> Result<u32> {
        Ok(self
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))?)
    }
    pub fn has_table(&self, name: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1",
                [name],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }
    fn transaction<T>(&self, action: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.conn.execute_batch("BEGIN IMMEDIATE")?;
        match action(self) {
            Ok(value) => {
                self.conn.execute_batch("COMMIT")?;
                Ok(value)
            }
            Err(error) => {
                let _ = self.conn.execute_batch("ROLLBACK");
                Err(error)
            }
        }
    }
    pub fn get_memory(&self, id: &str) -> Result<Option<Memory>> {
        self.conn
            .query_row("SELECT * FROM memories WHERE id=?1", [id], map_memory)
            .optional()
            .map_err(Into::into)
    }
    pub fn list_memories(&self, include_inactive: bool) -> Result<Vec<Memory>> {
        let sql = if include_inactive {
            "SELECT * FROM memories ORDER BY updated_at DESC,id"
        } else {
            "SELECT * FROM memories WHERE status='active' AND (expires_at IS NULL OR expires_at > ?1) ORDER BY importance DESC,updated_at DESC,id"
        };
        let mut statement = self.conn.prepare(sql)?;
        let rows = if include_inactive {
            statement.query_map([], map_memory)?
        } else {
            statement.query_map([now_iso()], map_memory)?
        };
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }
    pub fn add_memory(&self, input: AddMemory) -> Result<Memory> {
        self.transaction(|db| {
            let scope = resolve_scope(&input.scope,input.project_id.as_deref(),input.session_id.as_deref()).map_err(StoreError::Domain)?;
            let body = redact_secrets(input.body.trim());
            if body.is_empty() { return Err(StoreError::Domain("memory body cannot be empty".into())); }
            let title = normalize_title(&redact_secrets(if input.title.trim().is_empty() { &body } else { &input.title }),200);
            let tier = if input.pinned { 1 } else { input.tier.clamp(1, 2) };
            let body_limit = if tier == 1 { TIER1_BODY_MAX_CHARS } else { TIER2_BODY_MAX_CHARS };
            if input.slot_key.is_none() && body.chars().count() > body_limit {
                return Err(StoreError::Domain(format!(
                    "tier {tier} body is limited to {body_limit} characters; shorten it or split it"
                )));
            }
            let hash = content_hash(&title,&body);
            if let Some(key) = &input.slot_key {
                if let Some(existing) = db.conn.query_row("SELECT * FROM memories WHERE scope=?1 AND slot_key=?2 AND status='active' LIMIT 1",params![scope.scope,key],map_memory).optional()? {
                    if existing.content_hash == hash {
                        if existing.tier != tier || existing.pinned != input.pinned {
                            let now = now_iso();
                            db.conn.execute("UPDATE memories SET tier=?1,pinned=?2,updated_at=?3 WHERE id=?4",params![tier,input.pinned,now,existing.id])?;
                            return Ok(db.get_memory(&existing.id)?.unwrap());
                        }
                        return Ok(existing);
                    }
                    let now = now_iso();
                    let gist = gist_for(tier, input.gist.clone().or_else(|| derive_gist(&body,None)));
                    db.conn.execute("UPDATE memories SET title=?1,body=?2,gist=?3,kind=?4,importance=?5,confidence=?6,tags=?7,pinned=?8,tier=?9,protected=?10,content_hash=?11,suspicious=?12,updated_at=?13 WHERE id=?14",params![title,body,gist,input.kind.as_str(),input.importance,input.confidence,serde_json::to_string(&input.tags)?,input.pinned,tier,input.protected.unwrap_or(existing.protected),hash,detect_suspicious(&format!("{title}\n{body}")),now,existing.id])?;
                    let memory = db.get_memory(&existing.id)?.unwrap();
                    db.log_event(&existing.id,"update",Some(&existing),Some(&memory),&input.actor)?;
                    return Ok(memory);
                }
            }
            if let Some(existing) = db.conn.query_row("SELECT * FROM memories WHERE content_hash=?1 AND scope=?2 AND status='active' LIMIT 1",params![hash,scope.scope],map_memory).optional()? { return Ok(existing); }
            ensure_tier_capacity(&db.conn, tier)?;
            let now = now_iso();
            let gist = gist_for(tier, input.gist.clone().or_else(|| derive_gist(&body,None)));
            let suspicious = detect_suspicious(&format!("{}\n{}",input.title,body)) || input.suspicious;
            let memory = Memory {
                id: new_memory_id(), scope: scope.scope, project_id: scope.project_id, session_id: scope.session_id,
                kind: input.kind, title, body, gist,
                owner: input.owner.clone(), team_id: input.team_id.clone(), visibility: input.visibility,
                importance: input.importance.clamp(0.0,1.0), confidence: input.confidence.clamp(0.0,1.0),
                status: "active".into(), pinned: input.pinned, tier, tags: input.tags.clone(), meta: input.meta.clone(),
                content_hash: hash, valid_from: Some(input.valid_from.clone().unwrap_or_else(|| now.clone())),
                valid_to: input.valid_to.clone(), created_at: now.clone(), updated_at: now, last_used_at: None,
                use_count: 0, source_session: input.source_session.clone(), source_turn: input.source_turn.clone(),
                source_path: input.source_path.clone(), slot_key: input.slot_key.clone(), trust: input.trust.clone(),
                suspicious,
                expires_at: input.expires_at.clone(), injected_count: 0, expanded_count: 0,
                protected: input.protected.unwrap_or(input.kind == MemoryKind::Constraint), success_count: 0,
                failure_count: 0, last_outcome_at: None, source_agent: input.source_agent.clone(),
            };
            db.insert_memory(&memory)?;
            db.log_event(&memory.id,"add",None,Some(&memory),&input.actor)?;
            Ok(memory)
        })
    }
    fn insert_memory(&self, memory: &Memory) -> Result<()> {
        self.conn.execute("INSERT INTO memories(id,scope,project_id,session_id,kind,title,body,gist,owner,team_id,visibility,importance,confidence,status,pinned,tier,tags,meta,content_hash,valid_from,valid_to,created_at,updated_at,last_used_at,use_count,source_session,source_turn,source_path,slot_key,trust,suspicious,expires_at,injected_count,expanded_count,protected,success_count,failure_count,last_outcome_at,source_agent) VALUES(:id,:scope,:project_id,:session_id,:kind,:title,:body,:gist,:owner,:team_id,:visibility,:importance,:confidence,:status,:pinned,:tier,:tags,:meta,:content_hash,:valid_from,:valid_to,:created_at,:updated_at,:last_used_at,:use_count,:source_session,:source_turn,:source_path,:slot_key,:trust,:suspicious,:expires_at,:injected_count,:expanded_count,:protected,:success_count,:failure_count,:last_outcome_at,:source_agent)",named_params!{
            ":id":memory.id,":scope":memory.scope,":project_id":memory.project_id,":session_id":memory.session_id,":kind":memory.kind.as_str(),":title":memory.title,":body":memory.body,":gist":memory.gist,":owner":memory.owner,":team_id":memory.team_id,":visibility":memory.visibility.as_str(),":importance":memory.importance,":confidence":memory.confidence,":status":memory.status,":pinned":memory.pinned,":tier":memory.tier,":tags":serde_json::to_string(&memory.tags)?,":meta":serde_json::to_string(&memory.meta)?,":content_hash":memory.content_hash,":valid_from":memory.valid_from,":valid_to":memory.valid_to,":created_at":memory.created_at,":updated_at":memory.updated_at,":last_used_at":memory.last_used_at,":use_count":memory.use_count,":source_session":memory.source_session,":source_turn":memory.source_turn,":source_path":memory.source_path,":slot_key":memory.slot_key,":trust":memory.trust,":suspicious":memory.suspicious,":expires_at":memory.expires_at,":injected_count":memory.injected_count,":expanded_count":memory.expanded_count,":protected":memory.protected,":success_count":memory.success_count,":failure_count":memory.failure_count,":last_outcome_at":memory.last_outcome_at,":source_agent":memory.source_agent,
        })?;
        Ok(())
    }
    pub fn set_tier(&self, id: &str, tier: u8) -> Result<Memory> {
        let tier = tier.clamp(1, 2);
        self.transaction(|db| {
            let before = db
                .get_memory(id)?
                .ok_or_else(|| StoreError::Domain(format!("memory not found: {id}")))?;
            if tier != before.tier {
                ensure_tier_capacity(&db.conn, tier)?;
            }
            db.conn.execute(
                "UPDATE memories SET tier=?1,updated_at=?2 WHERE id=?3",
                params![tier, now_iso(), id],
            )?;
            let memory = db.get_memory(id)?.unwrap();
            db.log_event(id, "tier", Some(&before), Some(&memory), "agent")?;
            Ok(memory)
        })
    }
    pub fn update_memory(
        &self,
        id: &str,
        title: Option<&str>,
        body: Option<&str>,
    ) -> Result<Memory> {
        self.transaction(|db| {
            let before = db.get_memory(id)?.ok_or_else(|| StoreError::Domain(format!("memory not found: {id}")))?;
            let next_title = normalize_title(&redact_secrets(title.unwrap_or(&before.title)),200);
            let next_body = redact_secrets(body.unwrap_or(&before.body).trim());
            if next_body.is_empty() { return Err(StoreError::Domain("memory body cannot be empty".into())); }
            let body_limit = if before.tier == 1 { TIER1_BODY_MAX_CHARS } else { TIER2_BODY_MAX_CHARS };
            if before.slot_key.is_none() && next_body.chars().count() > body_limit {
                return Err(StoreError::Domain(format!(
                    "tier {} body is limited to {body_limit} characters; shorten it or split it",
                    before.tier
                )));
            }
            let gist = gist_for(before.tier, derive_gist(&next_body,None));
            let hash = content_hash(&next_title,&next_body);
            db.conn.execute("UPDATE memories SET title=?1,body=?2,gist=?3,content_hash=?4,suspicious=?5,updated_at=?6 WHERE id=?7",params![next_title,next_body,gist,hash,detect_suspicious(&format!("{next_title}\n{next_body}")),now_iso(),id])?;
            let memory = db.get_memory(id)?.unwrap();
            db.log_event(id,"update",Some(&before),Some(&memory),"agent")?;
            Ok(memory)
        })
    }
    pub fn delete_memory(&self, id: &str) -> Result<()> {
        self.transaction(|db| {
            let before = db
                .get_memory(id)?
                .ok_or_else(|| StoreError::Domain(format!("memory not found: {id}")))?;
            db.conn.execute(
                "UPDATE memories SET status='deleted',valid_to=?1,updated_at=?1 WHERE id=?2",
                params![now_iso(), id],
            )?;
            db.log_event(id, "delete", Some(&before), None, "agent")?;
            Ok(())
        })
    }
    pub fn event_count(&self, id: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM events WHERE memory_id=?1",
            [id],
            |row| row.get(0),
        )?)
    }
    pub fn get_slot(&self, scope: &str, slot: &str) -> Result<Option<Memory>> {
        self.conn.query_row("SELECT * FROM memories WHERE scope=?1 AND slot_key=?2 AND status='active' ORDER BY updated_at DESC LIMIT 1",params![scope,slot],map_memory).optional().map_err(Into::into)
    }
    pub fn count_memories(&self, active_only: bool) -> Result<i64> {
        let sql = if active_only {
            "SELECT COUNT(*) FROM memories WHERE status='active'"
        } else {
            "SELECT COUNT(*) FROM memories WHERE status!='deleted'"
        };
        Ok(self.conn.query_row(sql, [], |row| row.get(0))?)
    }
    pub fn record_outcome(&self, id: &str, success: bool, note: Option<&str>) -> Result<Memory> {
        self.transaction(|db| {
            let before=db.get_memory(id)?.ok_or_else(||StoreError::Domain(format!("memory not found: {id}")))?;
            let field=if success { "success_count" } else { "failure_count" };
            let confidence_delta=if success { 0.02 } else { -0.1 };
            db.conn.execute(&format!("UPDATE memories SET {field}={field}+1,confidence=MAX(0.0,MIN(1.0,confidence+?1)),last_outcome_at=?2,updated_at=?2 WHERE id=?3"),params![confidence_delta,now_iso(),id])?;
            let memory=db.get_memory(id)?.unwrap();
            db.log_event(id,if success{"outcome_success"}else{"outcome_failure"},Some(&before),Some(&memory),note.unwrap_or("agent"))?;
            Ok(memory)
        })
    }
    pub fn recent_events(&self, limit: usize) -> Result<Vec<serde_json::Value>> {
        let mut statement=self.conn.prepare("SELECT seq,memory_id,action,before_json,after_json,actor,ts FROM events ORDER BY seq DESC LIMIT ?1")?;
        let rows=statement.query_map([limit as i64],|row| Ok(serde_json::json!({"seq":row.get::<_,i64>(0)?,"memoryId":row.get::<_,Option<String>>(1)?,"action":row.get::<_,String>(2)?,"before":row.get::<_,Option<String>>(3)?.and_then(|text|serde_json::from_str::<serde_json::Value>(&text).ok()),"after":row.get::<_,Option<String>>(4)?.and_then(|text|serde_json::from_str::<serde_json::Value>(&text).ok()),"actor":row.get::<_,Option<String>>(5)?,"ts":row.get::<_,String>(6)?})))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }
    pub fn upsert_embedding(
        &self,
        memory_id: &str,
        model: &str,
        vector: &[f32],
        content_hash: &str,
    ) -> Result<()> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let mut bytes = Vec::with_capacity(vector.len() * 4);
        for value in vector {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.conn.execute("INSERT INTO embeddings(memory_id,model,dim,vector,content_hash,updated_at) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(memory_id,model) DO UPDATE SET dim=excluded.dim,vector=excluded.vector,content_hash=excluded.content_hash,updated_at=excluded.updated_at",params![memory_id,model,vector.len() as i64,STANDARD.encode(bytes),content_hash,now_iso()])?;
        Ok(())
    }
    pub fn memories_without_embedding(&self, model: &str, limit: usize) -> Result<Vec<Memory>> {
        let mut statement = self.conn.prepare("SELECT m.* FROM memories m WHERE m.status='active' AND NOT EXISTS(SELECT 1 FROM embeddings e WHERE e.memory_id=m.id AND e.model=?1) ORDER BY m.importance DESC,m.updated_at DESC LIMIT ?2")?;
        Ok(statement
            .query_map(params![model, limit as i64], map_memory)?
            .collect::<std::result::Result<Vec<_>, _>>()?)
    }
    pub fn embedding_count(&self, model: Option<&str>) -> Result<i64> {
        let count = self.conn.query_row(
            "SELECT COUNT(*) FROM embeddings WHERE (?1 IS NULL OR model=?1)",
            [model],
            |row| row.get(0),
        )?;
        Ok(count)
    }
    /// Every vector of one model, bounded by `limit`. Used to seed candidates when the
    /// lexical arms find nothing: a paraphrase in another language has no tokens in common
    /// with the stored text, so it can only be reached through the vector space.
    pub fn all_vector_rows(&self, model: &str, limit: usize) -> Result<Vec<(String, String)>> {
        let mut statement = self
            .conn
            .prepare("SELECT memory_id,vector FROM embeddings WHERE model=?1 LIMIT ?2")?;
        let rows = statement.query_map(params![model, limit as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }
    pub fn vector_rows(&self, model: &str, ids: &[String]) -> Result<Vec<(String, String)>> {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut output = vec![];
        for batch in ids.chunks(400) {
            let placeholders = vec!["?"; batch.len()].join(",");
            let sql = format!(
                "SELECT memory_id,vector FROM embeddings WHERE model=? AND memory_id IN ({placeholders})"
            );
            let mut values = vec![rusqlite::types::Value::Text(model.into())];
            values.extend(batch.iter().cloned().map(rusqlite::types::Value::Text));
            let mut statement = self.conn.prepare(&sql)?;
            let rows = statement.query_map(rusqlite::params_from_iter(values), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            output.extend(rows.collect::<std::result::Result<Vec<_>, _>>()?);
        }
        Ok(output)
    }
    fn log_event(
        &self,
        id: &str,
        action: &str,
        before: Option<&Memory>,
        after: Option<&Memory>,
        actor: &str,
    ) -> Result<()> {
        self.conn.execute("INSERT INTO events(memory_id,action,before_json,after_json,actor,ts) VALUES(?1,?2,?3,?4,?5,?6)",params![id,action,before.map(serde_json::to_string).transpose()?,after.map(serde_json::to_string).transpose()?,actor,now_iso()])?;
        Ok(())
    }
}

pub fn map_memory(row: &Row<'_>) -> rusqlite::Result<Memory> {
    let kind = match row.get::<_, String>("kind")?.as_str() {
        "preference" => MemoryKind::Preference,
        "decision" => MemoryKind::Decision,
        "procedure" => MemoryKind::Procedure,
        "episode" => MemoryKind::Episode,
        "constraint" => MemoryKind::Constraint,
        "lesson" => MemoryKind::Lesson,
        _ => MemoryKind::Fact,
    };
    let visibility = if row.get::<_, String>("visibility")? == "shared" {
        Visibility::Shared
    } else {
        Visibility::Private
    };
    let tags = row.get::<_, String>("tags")?;
    let meta = row.get::<_, String>("meta")?;
    Ok(Memory {
        id: row.get("id")?,
        scope: row.get("scope")?,
        project_id: row.get("project_id")?,
        session_id: row.get("session_id")?,
        kind,
        title: row.get("title")?,
        body: row.get("body")?,
        gist: row.get("gist")?,
        owner: row.get("owner")?,
        team_id: row.get("team_id")?,
        visibility,
        importance: row.get("importance")?,
        confidence: row.get("confidence")?,
        status: row.get("status")?,
        pinned: row.get::<_, i64>("pinned")? != 0,
        tier: row.get::<_, i64>("tier").unwrap_or(2).clamp(1, 2) as u8,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        meta: serde_json::from_str(&meta).unwrap_or_else(|_| serde_json::json!({})),
        content_hash: row.get("content_hash")?,
        valid_from: row.get("valid_from")?,
        valid_to: row.get("valid_to")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        last_used_at: row.get("last_used_at")?,
        use_count: row.get("use_count")?,
        source_session: row.get("source_session")?,
        source_turn: row.get("source_turn")?,
        source_path: row.get("source_path")?,
        slot_key: row.get("slot_key")?,
        trust: row.get("trust")?,
        suspicious: row.get::<_, i64>("suspicious")? != 0,
        expires_at: row.get("expires_at")?,
        injected_count: row.get("injected_count")?,
        expanded_count: row.get("expanded_count")?,
        protected: row.get::<_, i64>("protected")? != 0,
        success_count: row.get("success_count")?,
        failure_count: row.get("failure_count")?,
        last_outcome_at: row.get("last_outcome_at")?,
        source_agent: row.get("source_agent")?,
    })
}
