use assert_cmd::Command;
use serde_json::Value;

fn command(home: &std::path::Path) -> Command {
    let mut command = Command::cargo_bin("echoes").unwrap();
    command
        .env("ECHOES_HOME", home)
        .env("KIMI_CODE_HOME", home)
        .env_remove("ECHOES_DATABASE_URL")
        .env_remove("ECHOES_URL");
    command
}

#[test]
fn cli_add_search_get_stats_and_storage_round_trip() {
    let home = tempfile::tempdir().unwrap();
    let added = command(home.path())
        .args(["add", "Production deploys with Docker Compose", "--json"])
        .output()
        .unwrap();
    assert!(
        added.status.success(),
        "{}",
        String::from_utf8_lossy(&added.stderr)
    );
    let value: Value = serde_json::from_slice(&added.stdout).unwrap();
    let id = value["id"].as_str().unwrap().to_string();
    let searched = command(home.path())
        .args(["search", "docker compose", "--json"])
        .output()
        .unwrap();
    assert!(searched.status.success());
    let result: Value = serde_json::from_slice(&searched.stdout).unwrap();
    assert_eq!(result[0]["memory"]["id"], id);
    let fetched = command(home.path())
        .args(["get", &id, "--json"])
        .output()
        .unwrap();
    assert!(fetched.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&fetched.stdout).unwrap()["id"],
        id
    );
    let stats = command(home.path())
        .args(["stats", "--json"])
        .output()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&stats.stdout).unwrap()["memories"],
        1
    );
    let storage = command(home.path())
        .args(["storage", "--json"])
        .output()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&storage.stdout).unwrap()["driver"],
        "sqlite"
    );
}

#[test]
fn session_start_hook_emits_kimi_context_and_fails_open() {
    let home = tempfile::tempdir().unwrap();
    command(home.path())
        .args(["add", "A pinned rule for the session", "--pinned", "--json"])
        .output()
        .unwrap();
    let output = command(home.path())
        .args(["hook", "session-start", "--host", "kimi"])
        .write_stdin(r#"{"session_id":"s1","cwd":"."}"#)
        .output()
        .unwrap();
    assert!(output.status.success());
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        value["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap()
            .contains("<memory_context")
    );
    let marker: Value = serde_json::from_str(
        &std::fs::read_to_string(home.path().join("memory").join("active-project.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(marker["sessionId"], "s1");
    assert!(
        marker["projectId"]
            .as_str()
            .is_some_and(|id| id.len() == 12)
    );
    let bad = command(home.path())
        .args(["hook", "session-start", "--host", "kimi"])
        .write_stdin("not json")
        .output()
        .unwrap();
    assert!(bad.status.success());
}

#[test]
fn mcp_command_answers_initialize_and_tools_list() {
    let home = tempfile::tempdir().unwrap();
    let input = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\"}}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n";
    let output = command(home.path())
        .arg("mcp")
        .write_stdin(input)
        .output()
        .unwrap();
    assert!(output.status.success());
    let lines = String::from_utf8_lossy(&output.stdout);
    assert_eq!(lines.lines().count(), 2);
    assert!(
        lines
            .lines()
            .next()
            .unwrap()
            .contains("\"name\":\"echoes\"")
    );
    assert!(lines.lines().nth(1).unwrap().contains("\"action\""));
}

#[test]
fn stop_hook_captures_episode_learns_from_failure_and_auto_captures() {
    let home = tempfile::tempdir().unwrap();
    let transcript = home.path().join("transcript.jsonl");
    std::fs::write(
        &transcript,
        concat!(
            "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"Please run the suite and remember that the staging host is 10.0.0.5\"}]}}\n",
            "{\"type\":\"assistant\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"test result: FAILED. 2 passed; 1 failed\"}]}}\n"
        ),
    )
    .unwrap();
    let payload = serde_json::json!({
        "session_id": "s1",
        "cwd": ".",
        "transcript_path": transcript.display().to_string()
    });
    let output = command(home.path())
        .args(["hook", "stop", "--host", "kimi"])
        .write_stdin(payload.to_string())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        value["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap()
            .contains("failure-evidence")
    );
    let episodes = command(home.path())
        .args(["episodes", "--json"])
        .output()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&episodes.stdout)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let captured = command(home.path())
        .args(["search", "staging host", "--json"])
        .output()
        .unwrap();
    let results: Value = serde_json::from_slice(&captured.stdout).unwrap();
    assert!(results.as_array().unwrap().iter().any(|entry| {
        entry["memory"]["body"]
            .as_str()
            .unwrap()
            .contains("10.0.0.5")
    }));
}
