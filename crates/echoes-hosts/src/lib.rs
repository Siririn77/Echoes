use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    Kimi,
    Claude,
    Codex,
    Gemini,
    Cursor,
    OpenCode,
}
impl Host {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Kimi => "kimi",
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Cursor => "cursor",
            Self::OpenCode => "opencode",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_lowercase().as_str() {
            "kimi" => Some(Self::Kimi),
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "gemini" => Some(Self::Gemini),
            "cursor" => Some(Self::Cursor),
            "opencode" => Some(Self::OpenCode),
            _ => None,
        }
    }
    const fn context_limit(self) -> usize {
        match self {
            Self::Kimi | Self::OpenCode => 12000,
            Self::Claude | Self::Codex | Self::Gemini | Self::Cursor => 10000,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HookPayload {
    pub host: String,
    pub event: Option<String>,
    pub raw_event: Option<String>,
    pub session_id: Option<String>,
    pub cwd: String,
    pub prompt: String,
    pub transcript_path: Option<String>,
    pub turn_id: Option<String>,
    pub stop_hook_active: bool,
    pub response_text: Option<String>,
    pub source: Option<String>,
    pub payload: Value,
}
fn string_field(payload: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| {
            payload
                .get(*key)
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_default()
}
pub fn detect_host(payload: &Value, explicit: Option<&str>) -> Host {
    if let Some(host) = explicit.and_then(Host::parse) {
        return host;
    }
    if payload.get("cursor_version").is_some()
        || (payload.get("conversation_id").is_some() && payload.get("generation_id").is_some())
    {
        return Host::Cursor;
    }
    if matches!(
        payload.get("hook_event_name").and_then(Value::as_str),
        Some("BeforeAgent" | "AfterAgent" | "PreCompress")
    ) {
        return Host::Gemini;
    }
    if std::env::var_os("CLAUDECODE").is_some()
        || std::env::var_os("CLAUDE_CODE_ENTRYPOINT").is_some()
    {
        return Host::Claude;
    }
    if std::env::var_os("GEMINI_CLI").is_some() {
        return Host::Gemini;
    }
    if std::env::var_os("CURSOR_TRACE_ID").is_some() {
        return Host::Cursor;
    }
    if std::env::var_os("CODEX_HOME").is_some() || payload.get("turn_id").is_some() {
        return Host::Codex;
    }
    Host::Kimi
}
pub fn normalize_payload(payload: &Value, host: Host, event: Option<&str>) -> HookPayload {
    let direct_cwd = string_field(payload, &["cwd", "working_directory"]);
    let cwd = if direct_cwd.is_empty() {
        payload
            .get("workspace_roots")
            .and_then(Value::as_array)
            .and_then(|values| values.first())
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                std::env::current_dir()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            })
    } else {
        direct_cwd
    };
    HookPayload {
        host: host.as_str().into(),
        event: event.map(str::to_owned).or_else(|| {
            payload
                .get("hook_event_name")
                .or_else(|| payload.get("hookEventName"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        }),
        raw_event: string_field(payload, &["hook_event_name", "hookEventName"]).into_nonempty(),
        session_id: string_field(payload, &["session_id", "sessionId", "conversation_id"])
            .into_nonempty(),
        cwd,
        prompt: string_field(payload, &["prompt", "user_prompt", "text", "message"]),
        transcript_path: string_field(payload, &["transcript_path"]).into_nonempty(),
        turn_id: string_field(payload, &["turn_id", "generation_id"]).into_nonempty(),
        stop_hook_active: payload
            .get("stop_hook_active")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || payload
                .get("loop_count")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                > 0,
        response_text: string_field(
            payload,
            &["response_text", "last_assistant_message", "prompt_response"],
        )
        .into_nonempty(),
        source: string_field(payload, &["source", "trigger"]).into_nonempty(),
        payload: payload.clone(),
    }
}
trait NonEmpty {
    fn into_nonempty(self) -> Option<String>;
}
impl NonEmpty for String {
    fn into_nonempty(self) -> Option<String> {
        (!self.is_empty()).then_some(self)
    }
}
pub fn clamp_context(text: &str, host: Host) -> String {
    let limit = host.context_limit();
    if text.chars().count() <= limit {
        return text.into();
    }
    let slice = text.chars().take(limit).collect::<String>();
    if let Some(close) = slice.rfind("</") {
        if close > limit / 2 {
            if let Some(end) = slice[close..].find('>') {
                return slice[..close + end + 1].into();
            }
        }
    }
    format!(
        "{}…",
        slice.rsplit_once('\n').map_or_else(
            || slice
                .chars()
                .take(limit.saturating_sub(1))
                .collect::<String>(),
            |(left, _)| left.into()
        )
    )
}
pub fn host_event_name(host: Host, event: &str) -> Option<&'static str> {
    match host {
        Host::Claude | Host::Codex => Some(match event {
            "session-start" => "SessionStart",
            "user-prompt" => "UserPromptSubmit",
            "stop" => "Stop",
            "pre-compact" => "PreCompact",
            "session-end" => "SessionEnd",
            _ => return None,
        }),
        Host::Gemini => Some(match event {
            "session-start" => "SessionStart",
            "user-prompt" => "BeforeAgent",
            "stop" => "AfterAgent",
            "pre-compact" => "PreCompress",
            "session-end" => "SessionEnd",
            _ => return None,
        }),
        _ => None,
    }
}
pub fn hook_output(host: Host, event: &str, text: &str) -> Option<Value> {
    if text.is_empty() {
        return None;
    }
    let value = clamp_context(text, host);
    match host {
        Host::Kimi => Some(json!({"hookSpecificOutput":{"additionalContext":value}})),
        Host::Claude | Host::Codex => {
            if event == "stop" {
                Some(json!({"decision":"block","reason":value}))
            } else {
                host_event_name(host,event).map(|name| json!({"hookSpecificOutput":{"hookEventName":name,"additionalContext":value}}))
            }
        }
        Host::Gemini => {
            if event == "stop" {
                Some(json!({"decision":"deny","reason":value}))
            } else {
                Some(json!({"hookSpecificOutput":{"additionalContext":value}}))
            }
        }
        Host::Cursor => {
            if event == "session-start" {
                Some(json!({"additional_context":value}))
            } else if event == "stop" {
                Some(json!({"followup_message":value}))
            } else {
                None
            }
        }
        Host::OpenCode => None,
    }
}
pub fn hook_command(host: Host, event: &str) -> String {
    format!("echoes hook {event} --host {}", host.as_str())
}
