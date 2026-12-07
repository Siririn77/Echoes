use echoes_domain::Config;
use echoes_hosts::HookPayload;
use echoes_store::{AddEpisode, AddMemory, Database};
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};

#[derive(Debug, Default)]
pub struct Turn {
    pub user: String,
    pub assistant: String,
    pub transcript: String,
}

fn text_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(text_of)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(map) => map
            .get("text")
            .or_else(|| map.get("content"))
            .map(text_of)
            .unwrap_or_default(),
        _ => String::new(),
    }
}

fn message_role(record: &Value) -> Option<(String, String)> {
    let role = record
        .get("role")
        .or_else(|| record.get("type"))
        .or_else(|| {
            record
                .get("message")
                .and_then(|message| message.get("role"))
        })
        .and_then(Value::as_str)?;
    let content = record
        .get("message")
        .and_then(|message| message.get("content"))
        .or_else(|| record.get("content"))
        .or_else(|| record.get("text"))
        .map(text_of)
        .unwrap_or_default();
    Some((role.to_lowercase(), content))
}

/// Reads the tail of a host transcript and picks the last user and assistant
/// messages. Unknown shapes are skipped rather than guessed at.
pub fn read_transcript(path: &str) -> Turn {
    let mut turn = Turn::default();
    let Ok(mut file) = std::fs::File::open(path) else {
        return turn;
    };
    let Ok(length) = file.metadata().map(|meta| meta.len()) else {
        return turn;
    };
    let start = length.saturating_sub(256 * 1024);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return turn;
    }
    let mut buffer = String::new();
    if file.read_to_string(&mut buffer).is_err() {
        return turn;
    }
    turn.transcript = buffer.clone();
    for line in buffer.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some((role, content)) = message_role(&record) else {
            continue;
        };
        if content.trim().is_empty() {
            continue;
        }
        if role.contains("user") {
            turn.user = content;
        } else if role.contains("assistant") {
            turn.assistant = content;
        }
    }
    turn
}

const FAILURE_MARKERS: &[&str] = &[
    "test result: FAILED",
    "error[E",
    "Traceback (most recent call last)",
    "npm ERR!",
    "FAILED",
    "panicked at",
    "fatal error",
    "Segmentation fault",
    "exit code 1",
    "compilation failed",
];

pub fn failure_evidence(text: &str) -> Option<String> {
    if text.trim().is_empty() {
        return None;
    }
    for line in text.lines() {
        let trimmed = line.trim();
        if FAILURE_MARKERS
            .iter()
            .any(|marker| trimmed.contains(marker))
        {
            let summary: String = trimmed.chars().take(200).collect();
            return Some(summary);
        }
    }
    None
}

fn capture_phrase(text: &str) -> Option<String> {
    let trimmed = text.trim();
    for marker in [
        "remember that ",
        "Remember that ",
        "запомни, что ",
        "Запомни, что ",
        "记住",
    ] {
        if let Some(index) = trimmed.find(marker) {
            let rest = trimmed[index + marker.len()..].trim();
            if rest.len() >= 8 {
                return Some(rest.chars().take(600).collect());
            }
        }
    }
    None
}

/// Stop hook: capture the turn, learn from a failed command, and auto-capture
/// explicit "remember that" phrasing. Returns text to inject, if any.
pub fn run_stop(db: &Database, config: &Config, payload: &HookPayload) -> String {
    let turn = payload
        .transcript_path
        .as_deref()
        .map(read_transcript)
        .unwrap_or_default();
    let assistant = payload
        .response_text
        .clone()
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| turn.assistant.clone());
    let user = if payload.prompt.trim().is_empty() {
        turn.user.clone()
    } else {
        payload.prompt.clone()
    };
    let _ = db.add_episode(AddEpisode {
        session_id: payload.session_id.clone(),
        turn_id: payload.turn_id.clone(),
        project_id: echoes_domain::project_identity(std::path::Path::new(&payload.cwd))
            .project_id
            .into(),
        cwd: Some(payload.cwd.clone()),
        user_prompt: user.chars().take(4000).collect(),
        response_text: assistant.chars().take(4000).collect(),
        transcript_path: payload.transcript_path.clone(),
        stop_hook_active: payload.stop_hook_active,
    });

    if config.auto_capture && config.mode == "sovereign" {
        let mut captured = 0;
        for candidate in [user.clone(), assistant.clone()] {
            if captured >= config.auto_capture_max_per_turn {
                break;
            }
            if let Some(content) = capture_phrase(&candidate) {
                let scope =
                    echoes_domain::project_identity(std::path::Path::new(&payload.cwd)).scope;
                if db
                    .add_memory(AddMemory {
                        scope,
                        body: content,
                        source_session: payload.session_id.clone(),
                        actor: "hook".into(),
                        ..AddMemory::default()
                    })
                    .is_ok()
                {
                    captured += 1;
                }
            }
        }
    }

    if config.evidence_nudge && config.mode == "sovereign" && !payload.stop_hook_active {
        let haystack = format!("{}\n{}", assistant, turn.transcript);
        if let Some(evidence) = failure_evidence(&haystack) {
            return format!(
                "<memory_feedback purpose=\"failure-evidence\">\nA command failed: {}\nIf a stored memory contributed, call memory(action=\"outcome\", outcome=\"failure\", note=\"...\") with the id and the evidence. If it is unrelated, record nothing.\n</memory_feedback>",
                evidence
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            );
        }
    }
    String::new()
}

pub fn run_pre_compact(payload: &HookPayload) -> String {
    let identity = echoes_domain::project_identity(std::path::Path::new(&payload.cwd));
    format!(
        "<session_handoff_reminder>\nThe context is about to be compacted. Save where the work stands with memory(action=\"handoff_save\", goal=..., done=..., next=..., blockers=...) for project {}.\n</session_handoff_reminder>",
        identity.name
    )
}
