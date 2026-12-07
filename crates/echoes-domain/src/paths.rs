use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

pub fn resolve_home() -> PathBuf {
    std::env::var_os("ECHOES_HOME")
        .or_else(|| std::env::var_os("KIMI_CODE_HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".kimi-code"))
}
pub fn memory_dir() -> PathBuf {
    resolve_home().join("memory")
}
pub fn db_path() -> PathBuf {
    memory_dir().join("memory.db")
}
pub fn config_path() -> PathBuf {
    memory_dir().join("config.json")
}
pub fn active_project_path() -> PathBuf {
    memory_dir().join("active-project.json")
}
pub fn backups_dir() -> PathBuf {
    memory_dir().join("backups")
}
pub fn ensure_memory_dir() -> std::io::Result<PathBuf> {
    let dir = memory_dir();
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}
fn git(cwd: &Path, args: &[&str]) -> String {
    Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .unwrap_or_default()
}
fn repo_name(remote: &str) -> Option<String> {
    remote
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .split(['/', ':'])
        .next_back()
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIdentity {
    pub cwd: PathBuf,
    pub root: PathBuf,
    pub remote: Option<String>,
    pub name: String,
    pub project_id: String,
    pub scope: String,
}
pub fn project_identity(cwd: &Path) -> ProjectIdentity {
    let resolved = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let root = git(&resolved, &["rev-parse", "--show-toplevel"]);
    let root = if root.is_empty() {
        resolved.clone()
    } else {
        PathBuf::from(root)
    };
    let remote = git(&resolved, &["remote", "get-url", "origin"]);
    let identity = if remote.is_empty() {
        format!("path:{}", root.display())
    } else {
        format!("remote:{remote}")
    };
    let project_id = hex::encode(Sha256::digest(identity.as_bytes()))[..12].to_string();
    let name = if remote.is_empty() {
        root.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    } else {
        repo_name(&remote).unwrap_or_default()
    };
    ProjectIdentity {
        cwd: resolved,
        root,
        remote: (!remote.is_empty()).then_some(remote),
        name,
        scope: format!("project:{project_id}"),
        project_id,
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveProject {
    pub cwd: PathBuf,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub root: Option<PathBuf>,
    pub name: Option<String>,
    pub remote: Option<String>,
    pub scope: Option<String>,
    pub ts: String,
}
pub fn write_active_project(mut project: ActiveProject) -> std::io::Result<PathBuf> {
    ensure_memory_dir()?;
    if project.scope.is_none() {
        project.scope = project
            .project_id
            .as_ref()
            .map(|id| format!("project:{id}"));
    }
    project.ts = crate::now_iso();
    let file = active_project_path();
    std::fs::write(&file, serde_json::to_vec(&project)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}
pub fn read_active_project(max_age_ms: i64) -> Option<ActiveProject> {
    let project: ActiveProject =
        serde_json::from_str(&std::fs::read_to_string(active_project_path()).ok()?).ok()?;
    let timestamp = chrono::DateTime::parse_from_rfc3339(&project.ts)
        .ok()?
        .timestamp_millis();
    (chrono::Utc::now().timestamp_millis() - timestamp <= max_age_ms).then_some(project)
}
