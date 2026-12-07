use assert_cmd::Command;
use serde_json::Value;
use std::path::Path;

fn command(home: &Path) -> Command {
    let mut command = Command::cargo_bin("echoes").unwrap();
    command
        .env("HOME", home)
        .env("ECHOES_HOME", home.join(".kimi-code"))
        .env_remove("CODEX_HOME")
        .env_remove("ECHOES_HOST");
    command
}

fn stderr(output: &std::process::Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn hosts_lists_every_adapter_and_user_paths() {
    let home = tempfile::tempdir().unwrap();
    let output = command(home.path())
        .args(["hosts", "--scope", "user", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", stderr(&output));
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["scope"], "user");
    let hosts = value["hosts"].as_array().unwrap();
    let ids = hosts
        .iter()
        .map(|host| host["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        ids,
        ["kimi", "claude", "codex", "gemini", "cursor", "opencode"]
    );
    let claude = hosts.iter().find(|host| host["id"] == "claude").unwrap();
    assert!(
        claude["configPath"]
            .as_str()
            .unwrap()
            .ends_with(".claude/settings.json")
    );
    assert_eq!(claude["configured"], false);
    let kimi = hosts.iter().find(|host| host["id"] == "kimi").unwrap();
    assert!(kimi["configPath"].is_null());
    assert_eq!(kimi["kind"], "plugin");
}

#[test]
fn init_prints_the_plan_without_writing() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let output = command(home.path())
        .args(["init", "--host", "claude", "--cwd"])
        .arg(project.path())
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", stderr(&output));
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["host"], "claude");
    assert_eq!(value["scope"], "project");
    assert_eq!(
        Path::new(value["files"][0]["path"].as_str().unwrap()),
        project.path().join(".claude/settings.json")
    );
    assert_eq!(
        value["files"][0]["data"]["hooks"]["SessionStart"][0]["hooks"][0]["command"],
        "echoes hook session-start --host claude"
    );
    assert_eq!(
        value["files"][1]["path"],
        project.path().join(".mcp.json").to_str().unwrap()
    );
    assert!(!project.path().join(".claude/settings.json").exists());
    assert!(!project.path().join(".mcp.json").exists());
}

#[test]
fn init_write_is_idempotent_and_uninstall_keeps_foreign_hooks() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let settings = project.path().join(".claude/settings.json");
    std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
    std::fs::write(
        &settings,
        serde_json::to_string(&serde_json::json!({
            "custom": {"keep": true},
            "hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "echo custom"}]}]}
        }))
        .unwrap(),
    )
    .unwrap();

    for _ in 0..2 {
        let output = command(home.path())
            .args(["init", "--host", "claude", "--cwd"])
            .arg(project.path())
            .args(["--write", "--json"])
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", stderr(&output));
    }

    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap();
    assert_eq!(saved["custom"]["keep"], true);
    let entries = saved["hooks"]["SessionStart"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["hooks"][0]["command"], "echo custom");
    assert_eq!(
        entries[1]["hooks"][0]["command"],
        "echoes hook session-start --host claude"
    );
    let mcp: Value =
        serde_json::from_str(&std::fs::read_to_string(project.path().join(".mcp.json")).unwrap())
            .unwrap();
    assert_eq!(mcp["mcpServers"]["echoes"]["command"], "echoes");

    let output = command(home.path())
        .args(["init", "--host", "claude", "--cwd"])
        .arg(project.path())
        .args(["--uninstall", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", stderr(&output));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["removed"].as_array().unwrap().len(), 2);
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap();
    assert_eq!(saved["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
    assert_eq!(
        saved["hooks"]["SessionStart"][0]["hooks"][0]["command"],
        "echo custom"
    );
    assert!(saved["hooks"].get("Stop").is_none());
    let mcp: Value =
        serde_json::from_str(&std::fs::read_to_string(project.path().join(".mcp.json")).unwrap())
            .unwrap();
    assert_eq!(mcp, serde_json::json!({}));
}

#[test]
fn init_opencode_writes_a_plugin_and_config() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let output = command(home.path())
        .args(["init", "--host", "opencode", "--cwd"])
        .arg(project.path())
        .args(["--write", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", stderr(&output));

    let plugin = project.path().join(".opencode/plugins/echoes.js");
    let source = std::fs::read_to_string(&plugin).unwrap();
    assert!(source.contains("Generated by \"echoes init --host opencode\""));
    assert!(source.contains("ctx.session.hook('context'"));
    assert!(source.contains("experimental.idle"));
    let config: Value = serde_json::from_str(
        &std::fs::read_to_string(project.path().join("opencode.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(config["mcp"]["servers"]["echoes"]["type"], "local");

    let output = command(home.path())
        .args(["init", "--host", "opencode", "--cwd"])
        .arg(project.path())
        .args(["--uninstall", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", stderr(&output));
    assert!(!plugin.exists());
    let config: Value = serde_json::from_str(
        &std::fs::read_to_string(project.path().join("opencode.json")).unwrap(),
    )
    .unwrap();
    assert!(config.get("mcp").is_none());
}

#[test]
fn init_rejects_kimi_missing_host_and_conflicting_flags() {
    let home = tempfile::tempdir().unwrap();
    let kimi = command(home.path())
        .args(["init", "--host", "kimi", "--json"])
        .output()
        .unwrap();
    assert!(!kimi.status.success());
    assert!(stderr(&kimi).contains("plugin"));

    let missing = command(home.path())
        .args(["init", "--json"])
        .output()
        .unwrap();
    assert!(!missing.status.success());
    assert!(stderr(&missing).contains("requires --host"));

    let conflicting = command(home.path())
        .args(["init", "--host", "claude", "--write", "--uninstall"])
        .output()
        .unwrap();
    assert!(!conflicting.status.success());
    assert!(stderr(&conflicting).contains("mutually exclusive"));
}
