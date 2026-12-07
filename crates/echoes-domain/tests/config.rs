use echoes_domain::{Config, load_config, write_config_patch};
use serde_json::json;

#[test]
fn defaults_and_nested_config_merge_survive_invalid_values() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("config.json");
    std::fs::write(
        &file,
        r#"{"promptTopK":9,"embeddings":{"enabled":true},"mode":42,"unknown":"ignored"}"#,
    )
    .unwrap();
    let config = load_config(&file);
    assert_eq!(config.prompt_top_k, 9);
    assert!(config.embeddings.enabled);
    assert_eq!(config.embeddings.provider, "local");
    assert_eq!(config.mode, "sovereign");
    assert_eq!(Config::default().prompt_top_k, 5);
}

#[test]
fn config_patch_preserves_other_keys_and_permissions() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("config.json");
    std::fs::write(&file, r#"{"custom":true,"promptTopK":4}"#).unwrap();
    write_config_patch(&file, &json!({"promptTopK": 7})).unwrap();
    let raw: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(raw["custom"], true);
    assert_eq!(raw["promptTopK"], 7);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
