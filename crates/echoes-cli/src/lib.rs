mod lifecycle;

use echoes_context::{build_prompt_context, build_session_start_context};
use echoes_domain::{
    ActiveProject, Config, MemoryKind, load_config, project_identity, write_active_project,
};
use echoes_embed::{Embedder, LocalEmbedder, backfill};
use echoes_hosts::adapters::{
    AdapterOptions, HostConfig, HostStatus, Scope, hosts_status, render, uninstall, write,
};
use echoes_hosts::{Host, detect_host, hook_command, hook_output, normalize_payload};
use echoes_mcp::McpServer;
use echoes_search::{SearchQuery, search_memories};
use echoes_store::{AddMemory, Database};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;

#[derive(Debug, Default)]
struct Args {
    positionals: Vec<String>,
    flags: HashMap<String, String>,
    json: bool,
}
impl Args {
    fn parse(values: &[String]) -> Self {
        let mut args = Self::default();
        let mut index = 0;
        while index < values.len() {
            let value = &values[index];
            if value == "--json" {
                args.json = true;
                index += 1;
                continue;
            }
            if let Some(flag) = value.strip_prefix("--") {
                if index + 1 < values.len() && !values[index + 1].starts_with("--") {
                    args.flags.insert(flag.into(), values[index + 1].clone());
                    index += 2;
                } else {
                    args.flags.insert(flag.into(), "true".into());
                    index += 1;
                }
                continue;
            }
            args.positionals.push(value.clone());
            index += 1;
        }
        args
    }
    fn flag(&self, name: &str) -> Option<&str> {
        self.flags.get(name).map(String::as_str)
    }
    fn has(&self, name: &str) -> bool {
        self.flags.contains_key(name)
    }
    fn text(&self) -> String {
        self.positionals.join(" ")
    }
}
fn db() -> Result<Database, String> {
    let target = std::env::var("ECHOES_SQLITE_FILE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| echoes_domain::db_path());
    Database::open(target).map_err(|error| error.to_string())
}
fn config() -> Config {
    load_config(&echoes_domain::config_path())
}
fn current_project() -> (Option<String>, String) {
    let project = project_identity(&std::env::current_dir().unwrap_or_default());
    (Some(project.project_id), project.name)
}
fn adapter_options(args: &Args) -> Result<AdapterOptions, String> {
    let scope_value = args.flag("scope").unwrap_or("project");
    let scope = Scope::parse(scope_value)
        .ok_or_else(|| format!("scope must be project or user, got \"{scope_value}\""))?;
    let cwd = match args.flag("cwd") {
        Some(path) => PathBuf::from(path),
        None => std::env::current_dir().map_err(|error| error.to_string())?,
    };
    let home = dirs::home_dir().ok_or("cannot resolve the home directory")?;
    Ok(AdapterOptions {
        scope,
        cwd,
        home,
        codex_home: std::env::var_os("CODEX_HOME").map(PathBuf::from),
    })
}
fn format_hosts(scope: Scope, hosts: &[HostStatus]) -> String {
    let mut lines = vec![format!(
        "{:<11} {:<9} {:<11} path ({})",
        "host",
        "detected",
        "configured",
        scope.as_str()
    )];
    for host in hosts {
        let detected = if host.detected { "yes" } else { "-" };
        let configured = if host.id == "kimi" {
            "plugin"
        } else if host.configured {
            "yes"
        } else {
            "no"
        };
        let path = host
            .config_path
            .as_ref()
            .map_or_else(|| "-".into(), |path| path.display().to_string());
        lines.push(format!(
            "{} {:<10} {:<9} {:<11} {}",
            if host.detected { '*' } else { ' ' },
            host.id,
            detected,
            configured,
            path
        ));
    }
    lines.push(String::new());
    lines.push("* current session host".into());
    lines.join("\n")
}
fn host_plan_text(config: &HostConfig) -> String {
    let mut lines = vec![format!(
        "{} ({})",
        config.host.as_str(),
        config.scope.as_str()
    )];
    for file in &config.files {
        lines.push(format!("{}: {}", file.label, file.path.display()));
        if let Some(data) = &file.data {
            lines.push(serde_json::to_string_pretty(data).unwrap_or_default());
        }
    }
    if let Some(toml) = &config.mcp_toml {
        lines.push(String::new());
        lines.push(toml.trim_end().into());
    }
    if !config.notes.is_empty() {
        lines.push(String::new());
        lines.extend(config.notes.iter().cloned());
    }
    lines.join("\n")
}
fn output_json(value: &impl serde::Serialize) -> Result<String, String> {
    serde_json::to_string_pretty(value).map_err(|error| error.to_string())
}
fn scope_for(args: &Args) -> (String, Option<String>, Option<String>) {
    match args.flag("scope").unwrap_or("project") {
        "global" => ("global".into(), None, None),
        "session" => (
            "session".into(),
            Some(args.flag("session").unwrap_or("cli-session").into()),
            None,
        ),
        explicit if explicit.starts_with("project:") => {
            (explicit.into(), Some(explicit[8..].into()), None)
        }
        explicit if explicit.starts_with("session:") => {
            (explicit.into(), None, Some(explicit[8..].into()))
        }
        _ => {
            let (project, _) = current_project();
            ("project".into(), project, None)
        }
    }
}
fn add(args: &Args) -> Result<String, String> {
    let body = args.text();
    if body.trim().is_empty() {
        return Err("content is required".into());
    }
    let (scope, project_id, session_id) = scope_for(args);
    let kind = match args.flag("kind").unwrap_or("fact") {
        "preference" => MemoryKind::Preference,
        "decision" => MemoryKind::Decision,
        "procedure" => MemoryKind::Procedure,
        "episode" => MemoryKind::Episode,
        "constraint" => MemoryKind::Constraint,
        "lesson" => MemoryKind::Lesson,
        _ => MemoryKind::Fact,
    };
    let db = db()?;
    let memory = db
        .add_memory(AddMemory {
            scope,
            project_id,
            session_id,
            kind,
            title: args.flag("title").unwrap_or_default().into(),
            body,
            gist: args.flag("gist").map(str::to_owned),
            importance: args
                .flag("importance")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0.5),
            pinned: args.has("pinned"),
            tier: args
                .flag("tier")
                .and_then(|value| value.parse::<u8>().ok())
                .unwrap_or_else(|| if args.has("pinned") { 1 } else { 2 })
                .clamp(1, 2),
            tags: args
                .flag("tags")
                .map(|tags| {
                    tags.split(',')
                        .map(str::trim)
                        .filter(|tag| !tag.is_empty())
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
            protected: args.has("protected").then_some(true),
            slot_key: args.flag("key").map(str::to_owned),
            ..AddMemory::default()
        })
        .map_err(|error| error.to_string())?;
    if args.json {
        output_json(&memory)
    } else {
        Ok(memory.id)
    }
}
fn search(args: &Args) -> Result<String, String> {
    let query = args.text();
    if query.trim().is_empty() {
        return Err("query is required".into());
    }
    let (project, session) = if let Some(project) = args.flag("project") {
        (
            Some(project.into()),
            args.flag("session").map(str::to_owned),
        )
    } else {
        (current_project().0, args.flag("session").map(str::to_owned))
    };
    let mut search = SearchQuery {
        query: query.clone(),
        project_id: project,
        session_id: session,
        limit: args
            .flag("limit")
            .and_then(|value| value.parse().ok())
            .unwrap_or(10),
        ..SearchQuery::default()
    };
    let cfg = config();
    search.scope_filter = true;
    let db = db()?;
    // Lexical first: it costs milliseconds. The embedding model costs seconds to load, so
    // it is worth paying only when the text arms came back thin — which is exactly the
    // Russian-question-against-English-memory case.
    let mut results = search_memories(&db, search.clone()).map_err(|error| error.to_string())?;
    if results.len() < 3 && cfg.embeddings.enabled {
        let embedder = echoes_embed::shared_embedder();
        if embedder.is_cached() {
            if let Ok(vector) = embedder.embed_query(&query) {
                search.query_vector = Some(vector);
                search.embedding_model = Some(embedder.model_id().into());
                search.min_similarity = cfg.embeddings.min_similarity;
                let widened = search_memories(&db, search).map_err(|error| error.to_string())?;
                if widened.len() > results.len() {
                    results = widened;
                }
            }
        }
    }
    if args.json {
        output_json(&results)
    } else {
        Ok(results
            .iter()
            .map(|entry| format!("{} — {}", entry.memory.id, entry.memory.title))
            .collect::<Vec<_>>()
            .join("\n"))
    }
}
fn record_context(
    db: &Database,
    session: Option<&str>,
    reason: &str,
    text: &str,
) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    db.record_injection(session, reason, &memory_ids_in(text), text.len(), None)
        .map_err(|error| error.to_string())
}
fn memory_ids_in(text: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut rest = text;
    while let Some(index) = rest.find("M:") {
        rest = &rest[index + 2..];
        let id = rest
            .chars()
            .take_while(|character| character.is_ascii_hexdigit())
            .take(12)
            .collect::<String>();
        if id.len() == 12 {
            let id = format!("M:{id}");
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    ids
}
fn session_start(args: &Args) -> Result<String, String> {
    session_start_with(args, None, None)
}
fn compaction_marker_path() -> PathBuf {
    echoes_domain::memory_dir().join("post-compact.json")
}
fn write_compaction_marker(session: Option<&str>) {
    let path = compaction_marker_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(
        &path,
        json!({"session":session,"ts":echoes_domain::now_iso()}).to_string(),
    );
}
fn clear_compaction_marker() {
    let _ = std::fs::remove_file(compaction_marker_path());
}
fn take_compaction_marker(session: Option<&str>) -> bool {
    let path = compaction_marker_path();
    let Ok(meta) = std::fs::metadata(&path) else {
        return false;
    };
    let fresh = meta
        .modified()
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_some_and(|elapsed| elapsed.as_secs() < 7200);
    if !fresh {
        clear_compaction_marker();
        return false;
    }
    let same = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|value| {
            value
                .get("session")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .is_none_or(|stored| session.is_none() || Some(stored.as_str()) == session);
    if !same {
        return false;
    }
    clear_compaction_marker();
    true
}
fn mark_active_project(cwd: Option<&str>, session: Option<&str>) {
    let path = cwd
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
    let identity = project_identity(&path);
    let _ = write_active_project(ActiveProject {
        cwd: path,
        project_id: Some(identity.project_id),
        session_id: session.map(str::to_owned),
        root: Some(identity.root),
        name: Some(identity.name),
        remote: identity.remote,
        scope: None,
        ts: String::new(),
    });
}
fn session_start_with(
    args: &Args,
    cwd: Option<&str>,
    session: Option<&str>,
) -> Result<String, String> {
    let (project, project_name) = if let Some(project) = args.flag("project") {
        (Some(project.into()), None)
    } else {
        let path = cwd
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
        let identity = project_identity(&path);
        (Some(identity.project_id), Some(identity.name))
    };
    let db = db()?;
    let session = args.flag("session").or(session);
    let text = build_session_start_context(
        &db,
        project.as_deref(),
        project_name.as_deref(),
        session,
        &config(),
        false,
    )
    .map_err(|error| error.to_string())?;
    record_context(&db, session, "session-start", &text)?;
    Ok(text)
}
fn prompt_context(
    prompt: &str,
    session: Option<&str>,
    cwd: Option<&str>,
) -> Result<String, String> {
    let path = cwd
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
    let identity = project_identity(&path);
    let db = db()?;
    let text = build_prompt_context(&db, Some(&identity.project_id), session, prompt, &config())
        .map_err(|error| error.to_string())?;
    record_context(&db, session, "prompt", &text)?;
    Ok(text)
}
fn run_hook(event: &str, args: &Args) -> Result<String, String> {
    let mut raw = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut raw)
        .map_err(|error| error.to_string())?;
    let payload = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
    let host = args
        .flag("host")
        .and_then(Host::parse)
        .unwrap_or_else(|| detect_host(&payload, None));
    let normalized = normalize_payload(&payload, host, Some(event));
    let cfg = config();
    let text = match event {
        "session-start" => {
            clear_compaction_marker();
            mark_active_project(
                (!normalized.cwd.is_empty()).then_some(normalized.cwd.as_str()),
                normalized.session_id.as_deref(),
            );
            session_start_with(
                args,
                (!normalized.cwd.is_empty()).then_some(normalized.cwd.as_str()),
                normalized.session_id.as_deref(),
            )
            .unwrap_or_default()
        }
        "user-prompt" => {
            let session = normalized.session_id.as_deref();
            let hits = prompt_context(&normalized.prompt, session, Some(normalized.cwd.as_str()))
                .unwrap_or_default();
            if take_compaction_marker(session) {
                let mut full = session_start_with(
                    args,
                    (!normalized.cwd.is_empty()).then_some(normalized.cwd.as_str()),
                    session,
                )
                .unwrap_or_default();
                if !hits.is_empty() {
                    if !full.is_empty() {
                        full.push_str("\n\n");
                    }
                    full.push_str(&hits);
                }
                full
            } else {
                hits
            }
        }
        "stop" => db()
            .map(|db| lifecycle::run_stop(&db, &cfg, &normalized))
            .unwrap_or_default(),
        "pre-compact" => {
            write_compaction_marker(normalized.session_id.as_deref());
            lifecycle::run_pre_compact(&normalized)
        }
        _ => String::new(),
    };
    Ok(hook_output(host, event, &text)
        .map(|value| value.to_string())
        .unwrap_or_default())
}
fn run_mcp() -> Result<String, String> {
    let mut server = McpServer::new(db()?, config());
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        if let Some(response) = server.handle_line(&line) {
            writeln!(stdout, "{response}").map_err(|error| error.to_string())?;
            stdout.flush().map_err(|error| error.to_string())?;
        }
    }
    Ok(String::new())
}
fn help() -> String {
    ["echoes — private memory for one user","","USAGE","  echoes <command> [options] [--json]","","COMMANDS","  add, edit, delete, list, get, search","  context, profile, handoff, map, outcome","  stats, storage, doctor, efficiency, export, import, episode, tier","  embed, backup, maintain, vacuum, history, log","  scan, project, links, conflicts, episodes, distilled, injections, consolidate","  setup, mode, profile, hosts, init, mcp, hook, help","","HOSTS","  hosts [--scope project|user] [--cwd PATH] [--json]","  init --host claude|codex|gemini|cursor|opencode","       [--scope project|user] [--cwd PATH] [--write|--uninstall] [--json]","","EMBEDDINGS","  Local multilingual-e5-small; run `echoes embed --download` once, then backfill with `echoes embed`."].join("\n")
}
pub fn run(argv: Vec<String>) -> Result<String, String> {
    let command = argv.first().map(String::as_str).unwrap_or("help");
    let args = Args::parse(argv.get(1..).unwrap_or_default());
    match command {
        "help" | "--help" | "-h" => Ok(help()),
        "add" | "remember" => add(&args),
        "tier" => {
            let id = args.positionals.first().ok_or("id is required")?;
            let tier = args
                .positionals
                .get(1)
                .ok_or("tier must be 1 or 2")?
                .parse::<u8>()
                .map_err(|_| "tier must be 1 or 2".to_string())?;
            if !(1..=2).contains(&tier) {
                return Err("tier must be 1 or 2".into());
            }
            let memory = db()?
                .set_tier(id, tier)
                .map_err(|error| error.to_string())?;
            if args.json {
                output_json(&memory)
            } else {
                Ok(format!("{} → tier {}", memory.id, memory.tier))
            }
        }
        "search" => search(&args),
        "get" => {
            let db = db()?;
            let id = args.positionals.first().ok_or("id is required")?;
            let memory = db
                .get_memory(id)
                .map_err(|error| error.to_string())?
                .ok_or_else(|| format!("memory not found: {id}"))?;
            if args.json {
                output_json(&memory)
            } else {
                Ok(format!(
                    "{}\n{}\n\n{}",
                    memory.id, memory.title, memory.body
                ))
            }
        }
        "list" => {
            let db = db()?;
            let mut memories = db
                .list_memories(args.has("all"))
                .map_err(|error| error.to_string())?;
            memories.truncate(
                args.flag("limit")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(50),
            );
            if args.json {
                output_json(&memories)
            } else {
                Ok(memories
                    .iter()
                    .map(|memory| format!("{} — {}", memory.id, memory.title))
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        "delete" | "forget" => {
            let id = args.positionals.first().ok_or("id is required")?;
            db()?.delete_memory(id).map_err(|error| error.to_string())?;
            Ok(json!({"id":id,"deleted":true}).to_string())
        }
        "edit" => {
            let id = args.positionals.first().ok_or("id is required")?;
            let db = db()?;
            let memory = db
                .update_memory(
                    id,
                    args.flag("title"),
                    args.flag("content").or_else(|| args.flag("body")),
                )
                .map_err(|error| error.to_string())?;
            if args.json {
                output_json(&memory)
            } else {
                Ok(memory.id)
            }
        }
        "stats" => {
            let db = db()?;
            let memories = db.count_memories(true).map_err(|error| error.to_string())?;
            output_json(&json!({
                "memories":memories,
                "embedded":db.embedding_count(Some(echoes_embed::LOCAL_MODEL_ID)).map_err(|error|error.to_string())?,
                "injections":db.injection_count().map_err(|error|error.to_string())?,
                "episodes":db.episode_count(None).map_err(|error|error.to_string())?,
                "mode":config().mode
            }))
        }
        "storage" => {
            let db = db()?;
            let (confirmed, pending) = db.link_counts().map_err(|error| error.to_string())?;
            output_json(
                &json!({"healthy":true,"driver":"sqlite","dialect":"sqlite","target":db.file(),"schemaVersion":db.schema_version().map_err(|error|error.to_string())?,"memories":db.count_memories(false).map_err(|error|error.to_string())?,"embeddings":db.embedding_count(None).map_err(|error|error.to_string())?,"links":{"confirmed":confirmed,"pending":pending},"episodes":db.episode_count(None).map_err(|error|error.to_string())?}),
            )
        }
        "doctor" => {
            let db = db()?;
            let cfg = config();
            let cached = LocalEmbedder::from_env().is_cached();
            output_json(&json!({
                "healthy":true,
                "schemaVersion":db.schema_version().map_err(|error|error.to_string())?,
                "memories":db.count_memories(false).map_err(|error|error.to_string())?,
                "embedded":db.embedding_count(Some(echoes_embed::LOCAL_MODEL_ID)).map_err(|error|error.to_string())?,
                "target":db.file(),
                "missingProfile":(["user","agent","workstyle"].iter().filter(|section|db.get_slot("global", &format!("profile.{section}")).ok().flatten().is_none()).map(|section|format!("profile.{section}")).collect::<Vec<_>>()),
                "embeddings":{"enabled":cfg.embeddings.enabled,"model":cfg.embeddings.model,"cached":cached}
            }))
        }
        "efficiency" => {
            let db = db()?;
            let memories = db.count_memories(true).map_err(|error| error.to_string())?;
            let embedded = db
                .embedding_count(Some(echoes_embed::LOCAL_MODEL_ID))
                .map_err(|error| error.to_string())?;
            output_json(
                &json!({"memories":memories,"embedded":embedded,"coverage":if memories>0{embedded as f64/memories as f64}else{0.0},"injections":db.injection_count().map_err(|error|error.to_string())?}),
            )
        }
        "context" => session_start(&args),
        "profile" => {
            let db = db()?;
            if args.flag("action") == Some("save") {
                for (field, slot) in [
                    ("user", "profile.user"),
                    ("agent", "profile.agent"),
                    ("workstyle", "profile.workstyle"),
                ] {
                    if let Some(value) = args.flag(field) {
                        db.add_memory(AddMemory {
                            scope: "global".into(),
                            title: format!("Profile {field}"),
                            body: value.into(),
                            slot_key: Some(slot.into()),
                            pinned: true,
                            protected: Some(true),
                            importance: 0.95,
                            ..AddMemory::default()
                        })
                        .map_err(|error| error.to_string())?;
                    }
                }
                Ok(json!({"saved":true}).to_string())
            } else {
                let slot = args
                    .flag("section")
                    .map(|section| format!("profile.{section}"))
                    .unwrap_or_else(|| "profile.user".into());
                Ok(db
                    .get_slot("global", &slot)
                    .map_err(|error| error.to_string())?
                    .map_or_else(|| "null".into(), |memory| memory.body))
            }
        }
        "handoff" => {
            let db = db()?;
            let (project, _) = current_project();
            let scope = project
                .map(|id| format!("project:{id}"))
                .unwrap_or_else(|| "global".into());
            if args.has("clear") {
                if let Some(memory) = db
                    .get_slot(&scope, "session.handoff")
                    .map_err(|error| error.to_string())?
                {
                    db.delete_memory(&memory.id)
                        .map_err(|error| error.to_string())?;
                }
                Ok(json!({"cleared":true}).to_string())
            } else if let Some(body) = args.flag("body") {
                db.add_memory(AddMemory {
                    scope,
                    title: "Session handoff".into(),
                    body: body.into(),
                    slot_key: Some("session.handoff".into()),
                    ..AddMemory::default()
                })
                .map_err(|error| error.to_string())?;
                Ok(json!({"saved":true}).to_string())
            } else {
                Ok(db
                    .get_slot(&scope, "session.handoff")
                    .map_err(|error| error.to_string())?
                    .map_or_else(|| "null".into(), |memory| memory.body))
            }
        }
        "map" => {
            let db = db()?;
            let (project, _) = current_project();
            let scope = project
                .map(|id| format!("project:{id}"))
                .unwrap_or_else(|| "global".into());
            if let Some(body) = args.flag("body") {
                db.add_memory(AddMemory {
                    scope,
                    title: "Project map".into(),
                    body: body.into(),
                    slot_key: Some("project.map".into()),
                    pinned: true,
                    protected: Some(true),
                    importance: 0.9,
                    ..AddMemory::default()
                })
                .map_err(|error| error.to_string())?;
                Ok(json!({"saved":true}).to_string())
            } else {
                let memory = db
                    .get_slot(&scope, "project.map")
                    .map_err(|error| error.to_string())?;
                if let Some(memory) = &memory {
                    if let Some(active) = echoes_domain::read_active_project(86_400_000) {
                        let _ = db.record_injection(
                            active.session_id.as_deref(),
                            "map_read",
                            std::slice::from_ref(&memory.id),
                            memory.body.len(),
                            None,
                        );
                    }
                }
                Ok(memory.map_or_else(|| "null".into(), |memory| memory.body))
            }
        }
        "outcome" => {
            let id = args.positionals.first().ok_or("id is required")?;
            let success = args.flag("outcome").unwrap_or("success") == "success";
            let memory = db()?
                .record_outcome(id, success, args.flag("note"))
                .map_err(|error| error.to_string())?;
            output_json(&memory)
        }
        "export" => output_json(
            &db()?
                .list_memories(true)
                .map_err(|error| error.to_string())?,
        ),
        "history" | "log" => output_json(
            &db()?
                .recent_events(
                    args.flag("limit")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(20),
                )
                .map_err(|error| error.to_string())?,
        ),
        "embed" => {
            let cfg = config();
            let embedder = LocalEmbedder::from_env();
            if args.has("download") {
                let vector = embedder
                    .embed_batch(&[embedder.passage_text("warmup")])
                    .map_err(|error| error.to_string())?;
                return output_json(
                    &json!({"downloaded":true,"dim":vector.first().map_or(0,Vec::len),"model":embedder.model_id()}),
                );
            }
            let embedded = backfill(&db()?, &embedder, cfg.embeddings.backfill_limit)
                .map_err(|error| error.to_string())?;
            output_json(&json!({"embedded":embedded,"model":embedder.model_id()}))
        }
        "setup" => {
            if let Some(next) = args.flag("project-map") {
                let enabled = match next {
                    "on" | "true" | "1" => true,
                    "off" | "false" | "0" => false,
                    other => return Err(format!("project-map must be on or off, got \"{other}\"")),
                };
                echoes_domain::write_config_patch(
                    &echoes_domain::config_path(),
                    &json!({"projectMap":enabled}),
                )
                .map_err(|error| error.to_string())?;
            }
            let cfg = config();
            let cached = LocalEmbedder::from_env().is_cached();
            output_json(
                &json!({"mode":cfg.mode,"projectMap":cfg.project_map,"database":echoes_domain::db_path(),"memoryDir":echoes_domain::memory_dir(),"embeddings":{"enabled":cfg.embeddings.enabled,"model":cfg.embeddings.model,"cached":cached}}),
            )
        }
        "mode" => {
            let next = args
                .flag("set")
                .or_else(|| args.positionals.first().map(String::as_str));
            if let Some(next) = next {
                if !matches!(next, "memory" | "sovereign") {
                    return Err("mode must be memory or sovereign".into());
                }
                echoes_domain::write_config_patch(
                    &echoes_domain::config_path(),
                    &json!({"mode":next}),
                )
                .map_err(|error| error.to_string())?;
            }
            output_json(&json!({"mode":config().mode}))
        }
        "scan" | "project" => {
            let project = project_identity(&std::env::current_dir().unwrap_or_default());
            output_json(
                &json!({"projectId":project.project_id,"name":project.name,"root":project.root,"scope":project.scope}),
            )
        }
        "hosts" => {
            let options = adapter_options(&args)?;
            let hosts = hosts_status(&options);
            if args.json {
                output_json(&json!({"scope":options.scope.as_str(),"hosts":hosts}))
            } else {
                Ok(format_hosts(options.scope, &hosts))
            }
        }
        "init" => {
            let host_id = args
                .flag("host")
                .filter(|value| *value != "true")
                .ok_or("echoes init requires --host claude|codex|gemini|cursor|opencode")?;
            let host = Host::parse(host_id).ok_or_else(|| {
                format!(
                    "unknown host \"{host_id}\" (expected claude, codex, gemini, cursor or opencode)"
                )
            })?;
            if args.has("write") && args.has("uninstall") {
                return Err("--write and --uninstall are mutually exclusive".into());
            }
            let options = adapter_options(&args)?;
            let config = render(host, &options).map_err(|error| error.to_string())?;
            if args.has("uninstall") {
                let report = uninstall(&config).map_err(|error| error.to_string())?;
                if args.json {
                    output_json(&json!({
                        "host":host.as_str(),
                        "scope":options.scope.as_str(),
                        "removed":report.removed,
                        "skipped":report.skipped
                    }))
                } else {
                    let mut lines = vec![format!(
                        "removed from {} ({})",
                        host.as_str(),
                        options.scope.as_str()
                    )];
                    lines.extend(
                        report
                            .removed
                            .iter()
                            .map(|path| format!("removed: {}", path.display())),
                    );
                    lines.extend(
                        report
                            .skipped
                            .iter()
                            .map(|path| format!("skipped: {}", path.display())),
                    );
                    Ok(lines.join("\n"))
                }
            } else if args.has("write") {
                let report = write(&config).map_err(|error| error.to_string())?;
                if args.json {
                    output_json(&json!({
                        "host":host.as_str(),
                        "scope":options.scope.as_str(),
                        "written":report.written,
                        "notes":report.notes
                    }))
                } else {
                    let mut lines = vec![format!("{} ({})", host.as_str(), options.scope.as_str())];
                    lines.extend(
                        report
                            .written
                            .iter()
                            .map(|path| format!("written: {}", path.display())),
                    );
                    lines.extend(report.notes);
                    Ok(lines.join("\n"))
                }
            } else if args.json {
                output_json(&json!({
                    "host":host.as_str(),
                    "scope":options.scope.as_str(),
                    "files":config.files,
                    "notes":config.notes,
                    "mcpToml":config.mcp_toml,
                    "hookCommand":hook_command(host, "session-start")
                }))
            } else {
                Ok(host_plan_text(&config))
            }
        }
        "maintain" => {
            let db = db()?;
            let cfg = config();
            let expired = db
                .expire_memories(&echoes_domain::now_iso())
                .map_err(|error| error.to_string())?;
            let (events, injections, episodes) = db
                .prune(
                    &echoes_domain::iso_days_ago(cfg.event_retention_days),
                    &echoes_domain::iso_days_ago(cfg.injection_retention_days),
                    &echoes_domain::iso_days_ago(cfg.episode_retention_days),
                )
                .map_err(|error| error.to_string())?;
            output_json(
                &json!({"expired":expired,"pruned":{"events":events,"injections":injections,"episodes":episodes},"memories":db.count_memories(false).map_err(|error|error.to_string())?}),
            )
        }
        "backup" => {
            let db = db()?;
            let dir = echoes_domain::backups_dir();
            std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
            let stamp = echoes_domain::now_iso().replace([':', '.'], "-");
            let target = dir.join(format!("memory-{stamp}.db"));
            db.backup_to(&target).map_err(|error| error.to_string())?;
            let keep = config().backup_keep;
            let mut backups = std::fs::read_dir(&dir)
                .map(|entries| {
                    entries
                        .filter_map(std::result::Result::ok)
                        .map(|entry| entry.path())
                        .filter(|path| path.extension().is_some_and(|ext| ext == "db"))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            backups.sort();
            let removed = backups.len().saturating_sub(keep);
            for stale in backups.into_iter().take(removed) {
                let _ = std::fs::remove_file(stale);
            }
            output_json(&json!({"path":target,"removed":removed}))
        }
        "vacuum" => {
            let db = db()?;
            db.connection()
                .execute_batch("VACUUM")
                .map_err(|error| error.to_string())?;
            output_json(
                &json!({"ok":true,"memories":db.count_memories(false).map_err(|error|error.to_string())?}),
            )
        }
        "links" => {
            let db = db()?;
            match args.positionals.first().map(String::as_str) {
                Some("accept" | "reject") => {
                    let from = args.positionals.get(1).ok_or("from id is required")?;
                    let to = args.positionals.get(2).ok_or("to id is required")?;
                    let relation = args.flag("relation").unwrap_or("relates_to");
                    let accept = args.positionals.first().map(String::as_str) == Some("accept");
                    let saved = db
                        .decide_link(from, to, relation, accept, "user")
                        .map_err(|error| error.to_string())?;
                    output_json(&json!({"saved":saved,"accepted":accept}))
                }
                _ => {
                    let links = db
                        .list_links(args.flag("origin"))
                        .map_err(|error| error.to_string())?;
                    let (confirmed, pending) =
                        db.link_counts().map_err(|error| error.to_string())?;
                    output_json(&json!({"links":links,"confirmed":confirmed,"pending":pending}))
                }
            }
        }
        "conflicts" => {
            output_json(&json!({"conflicts":db()?.conflicts().map_err(|error|error.to_string())?}))
        }
        "episodes" => output_json(
            &db()?
                .list_episodes(
                    args.flag("status").or(Some("raw")),
                    args.flag("limit")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(20),
                )
                .map_err(|error| error.to_string())?,
        ),
        "distilled" => {
            let db = db()?;
            if args.positionals.is_empty() {
                output_json(
                    &db.list_episodes(
                        Some("distilled"),
                        args.flag("limit")
                            .and_then(|value| value.parse().ok())
                            .unwrap_or(20),
                    )
                    .map_err(|error| error.to_string())?,
                )
            } else {
                let changed = db
                    .mark_episodes_distilled(&args.positionals)
                    .map_err(|error| error.to_string())?;
                output_json(&json!({"distilled":changed}))
            }
        }
        "injections" => output_json(
            &db()?
                .list_injections(
                    args.flag("limit")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(20),
                )
                .map_err(|error| error.to_string())?,
        ),
        "consolidate" => {
            let db = db()?;
            let dry_run = !args.has("apply");
            let (merged, removed) = db
                .consolidate(dry_run, config().dedupe.threshold)
                .map_err(|error| error.to_string())?;
            output_json(&json!({"merged":merged,"removed":removed,"dryRun":dry_run}))
        }
        "cycle" => {
            let db = db()?;
            let expired = db
                .expire_memories(&echoes_domain::now_iso())
                .map_err(|error| error.to_string())?;
            let (merged, removed) = db
                .consolidate(true, config().dedupe.threshold)
                .map_err(|error| error.to_string())?;
            output_json(
                &json!({"expired":expired,"duplicateGroups":merged,"duplicateRows":removed}),
            )
        }
        "episode" => {
            let id = db()?
                .add_episode(echoes_store::AddEpisode {
                    session_id: args.flag("session").map(str::to_owned),
                    project_id: current_project().0,
                    cwd: std::env::current_dir()
                        .ok()
                        .map(|path| path.display().to_string()),
                    user_prompt: args.flag("user").unwrap_or_default().into(),
                    response_text: args.flag("assistant").unwrap_or_default().into(),
                    transcript_path: args.flag("transcript").map(str::to_owned),
                    ..echoes_store::AddEpisode::default()
                })
                .map_err(|error| error.to_string())?;
            output_json(&json!({"id":id,"captured":id.is_some()}))
        }
        "import" => {
            let file = args.positionals.first().ok_or("file is required")?;
            let text = std::fs::read_to_string(file).map_err(|error| error.to_string())?;
            let imported: Value =
                serde_json::from_str(text.trim()).map_err(|error| error.to_string())?;
            let records = imported
                .as_array()
                .cloned()
                .or_else(|| imported.get("memories").and_then(Value::as_array).cloned())
                .ok_or("import expects an array of memories")?;
            let db = db()?;
            let mut count = 0;
            for record in records {
                let body = record
                    .get("body")
                    .or_else(|| record.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if body.trim().is_empty() {
                    continue;
                }
                let kind = match record.get("kind").and_then(Value::as_str) {
                    Some("preference") => MemoryKind::Preference,
                    Some("decision") => MemoryKind::Decision,
                    Some("procedure") => MemoryKind::Procedure,
                    Some("episode") => MemoryKind::Episode,
                    Some("constraint") => MemoryKind::Constraint,
                    Some("lesson") => MemoryKind::Lesson,
                    _ => MemoryKind::Fact,
                };
                db.add_memory(AddMemory {
                    scope: record
                        .get("scope")
                        .and_then(Value::as_str)
                        .unwrap_or("global")
                        .into(),
                    kind,
                    title: record
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .into(),
                    body: body.into(),
                    gist: record
                        .get("gist")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    importance: record
                        .get("importance")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.5),
                    pinned: record
                        .get("pinned")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    tags: record
                        .get("tags")
                        .and_then(Value::as_array)
                        .map(|tags| {
                            tags.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default(),
                    ..AddMemory::default()
                })
                .map_err(|error| error.to_string())?;
                count += 1;
            }
            output_json(&json!({"imported":count}))
        }
        "workspace" => Err(
            "team workspaces are not supported; Echoes keeps private memory for one user".into(),
        ),
        "mcp" => run_mcp(),
        "hook" => {
            let event = args.positionals.first().ok_or("event is required")?;
            run_hook(event, &args).or_else(|error| {
                eprintln!("[echoes] {event} hook failed: {error}");
                Ok(String::new())
            })
        }
        other => Err(format!("unknown command: {other}; run `echoes help`")),
    }
}
