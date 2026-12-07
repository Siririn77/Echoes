use rand::Rng;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MemoryKind {
    #[default]
    Fact,
    Preference,
    Decision,
    Procedure,
    Episode,
    Constraint,
    Lesson,
}

impl MemoryKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Fact => "fact",
            Self::Preference => "preference",
            Self::Decision => "decision",
            Self::Procedure => "procedure",
            Self::Episode => "episode",
            Self::Constraint => "constraint",
            Self::Lesson => "lesson",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkRelation {
    RelatesTo,
    Supersedes,
    DerivedFrom,
    Contradicts,
}

impl LinkRelation {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RelatesTo => "relates_to",
            Self::Supersedes => "supersedes",
            Self::DerivedFrom => "derived_from",
            Self::Contradicts => "contradicts",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Memory {
    pub id: String,
    pub scope: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub kind: MemoryKind,
    pub title: String,
    pub body: String,
    pub gist: Option<String>,
    pub owner: String,
    pub team_id: Option<String>,
    pub visibility: crate::Visibility,
    pub importance: f64,
    pub confidence: f64,
    pub status: String,
    pub pinned: bool,
    /// Tier 1 lives in the standing prompt; tier 2 is recall-only.
    pub tier: u8,
    pub tags: Vec<String>,
    pub meta: serde_json::Value,
    pub content_hash: String,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub last_used_at: Option<String>,
    pub use_count: i64,
    pub source_session: Option<String>,
    pub source_turn: Option<String>,
    pub source_path: Option<String>,
    pub slot_key: Option<String>,
    pub trust: String,
    pub suspicious: bool,
    pub expires_at: Option<String>,
    pub injected_count: i64,
    pub expanded_count: i64,
    pub protected: bool,
    pub success_count: i64,
    pub failure_count: i64,
    pub last_outcome_at: Option<String>,
    pub source_agent: Option<String>,
}

impl Default for Memory {
    fn default() -> Self {
        Self {
            id: String::new(),
            scope: "global".into(),
            project_id: None,
            session_id: None,
            kind: MemoryKind::Fact,
            title: String::new(),
            body: String::new(),
            gist: None,
            owner: "local".into(),
            team_id: None,
            visibility: crate::Visibility::Private,
            importance: 0.5,
            confidence: 0.8,
            status: "active".into(),
            pinned: false,
            tier: 2,
            tags: Vec::new(),
            meta: serde_json::json!({}),
            content_hash: String::new(),
            valid_from: None,
            valid_to: None,
            created_at: String::new(),
            updated_at: String::new(),
            last_used_at: None,
            use_count: 0,
            source_session: None,
            source_turn: None,
            source_path: None,
            slot_key: None,
            trust: "agent".into(),
            suspicious: false,
            expires_at: None,
            injected_count: 0,
            expanded_count: 0,
            protected: false,
            success_count: 0,
            failure_count: 0,
            last_outcome_at: None,
            source_agent: None,
        }
    }
}

pub fn now_iso() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

pub fn iso_days_ago(days: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::days(days.max(0)))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

fn new_id(prefix: char) -> String {
    let value = rand::rng().random::<u64>() & 0xffff_ffff_ffff;
    format!("{prefix}:{value:012x}")
}

pub fn new_memory_id() -> String {
    new_id('M')
}
pub fn new_episode_id() -> String {
    new_id('E')
}
