use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedScope {
    pub scope: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
}

pub fn resolve_scope(
    input: &str,
    project_id: Option<&str>,
    session_id: Option<&str>,
) -> Result<ResolvedScope, String> {
    let scope = if input.is_empty() { "project" } else { input };
    let resolved = match scope {
        "global" => ResolvedScope {
            scope: "global".into(),
            project_id: None,
            session_id: None,
        },
        "project" => ResolvedScope {
            scope: format!(
                "project:{}",
                project_id.ok_or("project scope requires projectId")?
            ),
            project_id: Some(project_id.unwrap().into()),
            session_id: None,
        },
        "session" => ResolvedScope {
            scope: format!(
                "session:{}",
                session_id.ok_or("session scope requires sessionId")?
            ),
            project_id: project_id.map(str::to_owned),
            session_id: session_id.map(str::to_owned),
        },
        value if value.starts_with("project:") && value.len() > 8 => ResolvedScope {
            scope: value.into(),
            project_id: Some(value[8..].into()),
            session_id: None,
        },
        value if value.starts_with("session:") && value.len() > 8 => ResolvedScope {
            scope: value.into(),
            project_id: project_id.map(str::to_owned),
            session_id: Some(value[8..].into()),
        },
        value if value.starts_with("project:") || value.starts_with("session:") => {
            return Err(format!("invalid {} scope", &value[..7]));
        }
        value => return Err(format!("unknown scope: {value}")),
    };
    Ok(resolved)
}

pub fn scope_matches(
    memory_scope: &str,
    project_id: Option<&str>,
    session_id: Option<&str>,
) -> bool {
    if memory_scope == "global" {
        return true;
    }
    if let Some(id) = project_id {
        if memory_scope == format!("project:{id}") {
            return true;
        }
    }
    if let Some(id) = session_id {
        if memory_scope == format!("session:{id}") {
            return true;
        }
    }
    false
}

pub fn scope_priority(memory_scope: &str) -> u8 {
    if memory_scope == "global" {
        1
    } else if memory_scope.starts_with("project:") {
        2
    } else if memory_scope.starts_with("session:") {
        3
    } else {
        0
    }
}
