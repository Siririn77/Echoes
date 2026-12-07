use crate::Memory;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceMode {
    #[default]
    Single,
    Team,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceRole {
    #[default]
    Admin,
    Member,
    Reader,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Visibility {
    #[default]
    Private,
    Shared,
}

impl Visibility {
    pub const fn as_str(self) -> &'static str {
        if matches!(self, Self::Shared) {
            "shared"
        } else {
            "private"
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceConfig {
    pub workspace_mode: WorkspaceMode,
    pub user_name: String,
    pub team_name: String,
    pub user_role: WorkspaceRole,
    pub workspace_configured: bool,
}
impl Default for WorkspaceConfig {
    fn default() -> Self {
        Self {
            workspace_mode: WorkspaceMode::Single,
            user_name: "local".into(),
            team_name: String::new(),
            user_role: WorkspaceRole::Admin,
            workspace_configured: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceIdentity {
    pub mode: WorkspaceMode,
    pub user: String,
    pub team: String,
    pub role: WorkspaceRole,
}

fn slug(value: &str, fallback: &str) -> String {
    let mut output = String::new();
    let mut dash = false;
    for character in value.trim().to_lowercase().chars() {
        if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
            output.push(character);
            dash = false;
        } else if !dash {
            output.push('-');
            dash = true;
        }
    }
    let result = output
        .trim_matches('-')
        .chars()
        .take(40)
        .collect::<String>();
    if result.is_empty() {
        fallback.into()
    } else {
        result
    }
}

pub fn workspace_identity(config: &WorkspaceConfig) -> WorkspaceIdentity {
    let env_mode = std::env::var("ECHOES_WORKSPACE")
        .unwrap_or_default()
        .to_lowercase();
    let mode = match env_mode.as_str() {
        "single" => WorkspaceMode::Single,
        "team" => WorkspaceMode::Team,
        _ => config.workspace_mode,
    };
    let user = std::env::var("ECHOES_USER").unwrap_or_else(|_| config.user_name.clone());
    let team = std::env::var("ECHOES_TEAM").unwrap_or_else(|_| config.team_name.clone());
    let role = std::env::var("ECHOES_ROLE")
        .unwrap_or_else(|_| format!("{:?}", config.user_role).to_lowercase());
    let role = match role.to_lowercase().as_str() {
        "admin" => WorkspaceRole::Admin,
        "reader" => WorkspaceRole::Reader,
        "member" => WorkspaceRole::Member,
        _ if mode == WorkspaceMode::Team => WorkspaceRole::Member,
        _ => WorkspaceRole::Admin,
    };
    WorkspaceIdentity {
        mode,
        user: slug(&user, "local"),
        team: if mode == WorkspaceMode::Team {
            slug(&team, "")
        } else {
            String::new()
        },
        role,
    }
}

pub fn personal_slot(base: &str, identity: &WorkspaceIdentity) -> String {
    if identity.mode != WorkspaceMode::Team {
        return base.into();
    }
    format!("{base}.{}", slug(&identity.user, "local"))
        .chars()
        .take(64)
        .collect()
}

pub fn can_write(identity: &WorkspaceIdentity, memory: &Memory, remove: bool) -> bool {
    if identity.mode == WorkspaceMode::Single || identity.role == WorkspaceRole::Admin {
        return true;
    }
    if identity.role == WorkspaceRole::Reader {
        return false;
    }
    if memory.owner == identity.user {
        return true;
    }
    memory.visibility == Visibility::Shared
        && memory.team_id.as_deref() == Some(identity.team.as_str())
        && !remove
}

pub fn owner_for(identity: &WorkspaceIdentity, fallback: &str) -> String {
    if identity.mode == WorkspaceMode::Team {
        slug(&identity.user, "local")
    } else {
        slug(fallback, "local")
    }
}

pub fn team_for(identity: &WorkspaceIdentity, fallback: &str) -> String {
    if identity.mode == WorkspaceMode::Team {
        slug(&identity.team, "")
    } else {
        slug(fallback, "")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisibilityFilter {
    pub sql: String,
    pub params: Vec<String>,
}
pub fn visibility_where(identity: &WorkspaceIdentity, alias: &str) -> VisibilityFilter {
    if identity.mode == WorkspaceMode::Single {
        return VisibilityFilter {
            sql: String::new(),
            params: vec![],
        };
    }
    let prefix = if alias.is_empty() {
        String::new()
    } else {
        format!("{alias}.")
    };
    if identity.team.is_empty() {
        return VisibilityFilter {
            sql: format!("({prefix}owner = ?)"),
            params: vec![identity.user.clone()],
        };
    }
    if identity.role == WorkspaceRole::Admin {
        return VisibilityFilter {
            sql: format!("({prefix}team_id = ? OR {prefix}owner = ?)"),
            params: vec![identity.team.clone(), identity.user.clone()],
        };
    }
    VisibilityFilter {
        sql: format!(
            "({prefix}owner = ? OR ({prefix}visibility = 'shared' AND {prefix}team_id = ?))"
        ),
        params: vec![identity.user.clone(), identity.team.clone()],
    }
}
