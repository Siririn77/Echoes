use echoes_hosts::{Host, clamp_context, detect_host, hook_output, normalize_payload};
use serde_json::json;

#[test]
fn normalizes_snake_and_camel_payload_fields() {
    let payload = json!({"session_id":"s1","working_directory":"/tmp/work","user_prompt":"hello","transcript_path":"/tmp/t.jsonl","loop_count":1});
    let normalized = normalize_payload(&payload, Host::Claude, Some("user-prompt"));
    assert_eq!(normalized.session_id.as_deref(), Some("s1"));
    assert_eq!(normalized.cwd, "/tmp/work");
    assert_eq!(normalized.prompt, "hello");
    assert!(normalized.stop_hook_active);
}

#[test]
fn host_envelopes_match_each_client_contract() {
    assert_eq!(
        hook_output(Host::Kimi, "user-prompt", "ctx"),
        Some(json!({"hookSpecificOutput":{"additionalContext":"ctx"}}))
    );
    assert_eq!(
        hook_output(Host::Claude, "stop", "ctx"),
        Some(json!({"decision":"block","reason":"ctx"}))
    );
    assert_eq!(
        hook_output(Host::Codex, "session-start", "ctx"),
        Some(
            json!({"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"ctx"}})
        )
    );
    assert_eq!(
        hook_output(Host::Gemini, "stop", "ctx"),
        Some(json!({"decision":"deny","reason":"ctx"}))
    );
    assert_eq!(
        hook_output(Host::Cursor, "session-start", "ctx"),
        Some(json!({"additional_context":"ctx"}))
    );
    assert_eq!(hook_output(Host::Cursor, "user-prompt", "ctx"), None);
    assert_eq!(hook_output(Host::OpenCode, "stop", "ctx"), None);
}

#[test]
fn detection_and_clamping_keep_host_contracts() {
    let empty = json!({});
    assert_eq!(detect_host(&empty, None), Host::Kimi);
    assert_eq!(detect_host(&empty, Some("claude")), Host::Claude);
    let payload = json!({"hook_event_name":"BeforeAgent"});
    assert_eq!(detect_host(&payload, None), Host::Gemini);
    let clamped = clamp_context(&"x".repeat(13000), Host::Kimi);
    assert!(clamped.ends_with('…'));
    assert!(clamped.chars().count() <= 12000);
}
