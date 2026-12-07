use crate::{Visibility, WorkspaceConfig, WorkspaceMode, WorkspaceRole};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EmbeddingConfig {
    pub enabled: bool,
    pub provider: String,
    pub url: Option<String>,
    pub model: String,
    pub api_key_env: String,
    pub timeout_ms: u64,
    pub min_similarity: f64,
    pub scan_limit: usize,
    pub backfill_limit: usize,
    pub cache_dir: Option<String>,
    pub service_idle_seconds: u64,
}
impl Default for EmbeddingConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            provider: "local".into(),
            url: None,
            model: "intfloat/multilingual-e5-small".into(),
            api_key_env: "OPENAI_API_KEY".into(),
            timeout_ms: 2000,
            min_similarity: 0.35,
            scan_limit: 5000,
            backfill_limit: 500,
            cache_dir: None,
            service_idle_seconds: 900,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DedupeConfig {
    pub mode: String,
    pub threshold: f64,
    pub candidate_limit: usize,
    pub min_grams: usize,
    pub use_embeddings: bool,
    pub llm: LlmConfig,
}
impl Default for DedupeConfig {
    fn default() -> Self {
        Self {
            mode: "merge".into(),
            threshold: 0.92,
            candidate_limit: 200,
            min_grams: 12,
            use_embeddings: false,
            llm: LlmConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    pub enabled: bool,
    pub provider: String,
    pub url: Option<String>,
    pub model: String,
    pub api_key_env: String,
    pub timeout_ms: u64,
    pub max_per_call: usize,
    pub candidates: usize,
}
impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: "openai".into(),
            url: None,
            model: "gpt-4o-mini".into(),
            api_key_env: "OPENAI_API_KEY".into(),
            timeout_ms: 20000,
            max_per_call: 8,
            candidates: 5,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FusionWeights {
    pub lexical: f64,
    pub semantic: f64,
    pub trigram: f64,
    pub graph: f64,
    pub identifier: f64,
}
impl Default for FusionWeights {
    fn default() -> Self {
        Self {
            lexical: 1.0,
            semantic: 1.0,
            trigram: 0.8,
            graph: 1.0,
            identifier: 1.2,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphLimits {
    pub seeds: usize,
    pub depth: usize,
    pub limit: usize,
    pub origins: Vec<String>,
}
impl Default for GraphLimits {
    fn default() -> Self {
        Self {
            seeds: 8,
            depth: 2,
            limit: 50,
            origins: vec!["curated".into()],
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FusionConfig {
    pub weights: FusionWeights,
    pub graph: GraphLimits,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LimitsConfig {
    pub max_body_chars: usize,
}
impl Default for LimitsConfig {
    fn default() -> Self {
        Self {
            max_body_chars: 20000,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateConfig {
    pub enabled: bool,
    pub remote: String,
    pub branch: String,
    pub check_hours: u64,
    pub auto_apply: bool,
}
impl Default for UpdateConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            remote: "github".into(),
            branch: "main".into(),
            check_hours: 24,
            auto_apply: false,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LinkConfig {
    pub max_degree: usize,
    pub max_per_window: usize,
    pub window_minutes: u64,
}
impl Default for LinkConfig {
    fn default() -> Self {
        Self {
            max_degree: 8,
            max_per_window: 12,
            window_minutes: 10,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub mode: String,
    /// "coding" keeps project scope, map and hooks; "assistant" is a single
    /// personal memory with two tiers and no project map.
    pub profile: String,
    pub workspace_mode: WorkspaceMode,
    pub workspace_configured: bool,
    pub user_name: String,
    pub team_name: String,
    pub user_role: WorkspaceRole,
    pub core_min_importance: f64,
    pub core_max_chars: usize,
    pub gist_injection: bool,
    pub secondary_limit: usize,
    pub secondary_max_chars: usize,
    pub prompt_top_k: usize,
    pub prompt_max_chars: usize,
    pub prompt_summary_chars: usize,
    pub prompt_standing: bool,
    pub prompt_detail_count: usize,
    pub prompt_min_score: f64,
    pub graph_boost: bool,
    pub importance_half_life_days: f64,
    pub archive_after_days: i64,
    pub episode_retention_days: i64,
    pub event_retention_days: i64,
    pub injection_retention_days: i64,
    pub ngram_scan_limit: usize,
    pub prompt_dedupe_window_minutes: i64,
    pub hot_use_threshold: i64,
    pub auto_capture: bool,
    pub auto_capture_max_per_turn: usize,
    pub evidence_nudge: bool,
    pub profile_nudge: bool,
    pub handoff_ttl_days: i64,
    pub handoff_stale_days: i64,
    pub project_map_nudge: bool,
    pub project_map_max_chars: usize,
    pub standing_map_chars: usize,
    pub project_map_stale_days: i64,
    pub distill_nudge_threshold: usize,
    pub distill_batch_limit: usize,
    pub limits: LimitsConfig,
    pub update: UpdateConfig,
    pub inject_suspicious: bool,
    pub backup_keep: usize,
    pub dedupe: DedupeConfig,
    pub embeddings: EmbeddingConfig,
    pub facts: LlmConfig,
    pub links: LinkConfig,
    pub links_nudge: bool,
    pub links_suggest: bool,
    pub fusion: FusionConfig,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            mode: "sovereign".into(),
            profile: "coding".into(),
            workspace_mode: WorkspaceMode::Single,
            workspace_configured: false,
            user_name: "local".into(),
            team_name: String::new(),
            user_role: WorkspaceRole::Admin,
            core_min_importance: 0.8,
            core_max_chars: 3000,
            gist_injection: true,
            secondary_limit: 200,
            secondary_max_chars: 12000,
            prompt_top_k: 5,
            prompt_max_chars: 1200,
            prompt_summary_chars: 160,
            prompt_standing: true,
            prompt_detail_count: 1,
            prompt_min_score: 0.35,
            graph_boost: true,
            importance_half_life_days: 90.0,
            archive_after_days: 180,
            episode_retention_days: 30,
            event_retention_days: 90,
            injection_retention_days: 30,
            ngram_scan_limit: 2000,
            prompt_dedupe_window_minutes: 30,
            hot_use_threshold: 5,
            auto_capture: true,
            auto_capture_max_per_turn: 3,
            evidence_nudge: true,
            profile_nudge: true,
            handoff_ttl_days: 14,
            handoff_stale_days: 3,
            project_map_nudge: true,
            project_map_max_chars: 6000,
            standing_map_chars: 1200,
            project_map_stale_days: 30,
            distill_nudge_threshold: 20,
            distill_batch_limit: 50,
            limits: LimitsConfig::default(),
            update: UpdateConfig::default(),
            inject_suspicious: false,
            backup_keep: 7,
            dedupe: DedupeConfig::default(),
            embeddings: EmbeddingConfig::default(),
            facts: LlmConfig::default(),
            links: LinkConfig::default(),
            links_nudge: true,
            links_suggest: true,
            fusion: FusionConfig::default(),
        }
    }
}
impl Config {
    pub fn workspace(&self) -> WorkspaceConfig {
        WorkspaceConfig {
            workspace_mode: self.workspace_mode,
            user_name: self.user_name.clone(),
            team_name: self.team_name.clone(),
            user_role: self.user_role,
            workspace_configured: self.workspace_configured,
        }
    }
    pub fn default_visibility(&self) -> Visibility {
        Visibility::Private
    }
}

fn same_kind(left: &Value, right: &Value) -> bool {
    matches!(
        (left, right),
        (Value::Null, Value::Null)
            | (Value::Bool(_), Value::Bool(_))
            | (Value::Number(_), Value::Number(_))
            | (Value::String(_), Value::String(_))
            | (Value::Array(_), Value::Array(_))
            | (Value::Object(_), Value::Object(_))
    )
}
fn merge_known(base: &mut Value, patch: &Value) {
    let (Value::Object(base_map), Value::Object(patch_map)) = (base, patch) else {
        return;
    };
    for (key, value) in patch_map {
        let Some(current) = base_map.get_mut(key) else {
            continue;
        };
        if matches!(current, Value::Object(_)) && matches!(value, Value::Object(_)) {
            merge_known(current, value);
        } else if same_kind(current, value) {
            *current = value.clone();
        }
    }
}
pub fn load_config(file: &Path) -> Config {
    let mut value = serde_json::to_value(Config::default()).unwrap();
    if let Ok(stored) = std::fs::read_to_string(file)
        .and_then(|text| serde_json::from_str(&text).map_err(std::io::Error::other))
    {
        merge_known(&mut value, &stored);
    }
    serde_json::from_value(value).unwrap_or_default()
}
pub fn write_config_patch(file: &Path, patch: &Value) -> std::io::Result<()> {
    let mut stored = std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if let (Some(base), Some(patch)) = (stored.as_object_mut(), patch.as_object()) {
        for (key, value) in patch {
            base.insert(key.clone(), value.clone());
        }
    }
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(
        file,
        format!("{}\n", serde_json::to_string_pretty(&stored).unwrap()),
    )?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

impl Config {
    /// Two products share this core. A coding agent lives inside a repository and needs
    /// project scope, a map and hooks; a personal assistant has one pool of memory, split
    /// by how urgently it must be in front of the model, not by directory.
    pub fn is_assistant(&self) -> bool {
        self.profile.eq_ignore_ascii_case("assistant")
    }
}
