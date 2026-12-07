use echoes_domain::Config;
use echoes_mcp::McpServer;
use echoes_store::Database;
use serde_json::{Value, json};

fn call(server: &mut McpServer, id: u64, name: &str, arguments: Value) -> Value {
    let line = json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":arguments}}).to_string();
    let response: Value = serde_json::from_str(&server.handle_line(&line).unwrap()).unwrap();
    responses(&response)
}
fn responses(value: &Value) -> Value {
    serde_json::from_str(value["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn handshake_lists_one_tool_with_all_actions_under_schema_cap() {
    let mut server = McpServer::new(Database::open(":memory:").unwrap(), Config::default());
    let init: Value = serde_json::from_str(&server.handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#).unwrap()).unwrap();
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "echoes");
    let unknown: Value = serde_json::from_str(&server.handle_line(r#"{"jsonrpc":"2.0","id":3,"method":"initialize","params":{"protocolVersion":"2026-01-01"}}"#).unwrap()).unwrap();
    assert_eq!(unknown["result"]["protocolVersion"], "2026-01-01");
    let bare: Value = serde_json::from_str(
        &server
            .handle_line(r#"{"jsonrpc":"2.0","id":4,"method":"initialize"}"#)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(bare["result"]["protocolVersion"], "2025-11-25");
    let tools: Value = serde_json::from_str(
        &server
            .handle_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 1);
    let tool = &tools["result"]["tools"][0];
    assert_eq!(tool["name"], "memory");
    let actions = tool["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    assert_eq!(actions.len(), 32);
    assert!(tool["inputSchema"].to_string().len() < 7000);
}

#[test]
fn add_search_get_and_legacy_storage_calls_flow_through_mcp() {
    let mut server = McpServer::new(Database::open(":memory:").unwrap(), Config::default());
    let added = call(
        &mut server,
        3,
        "memory",
        json!({"action":"add","content":"Production deploys with Docker Compose.","kind":"fact"}),
    );
    let id = added["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("M:"));
    let found = call(
        &mut server,
        4,
        "memory",
        json!({"action":"search","query":"docker compose","limit":5}),
    );
    assert_eq!(found.as_array().unwrap()[0]["memory"]["id"], id);
    let fetched = call(&mut server, 5, "memory", json!({"action":"get","id":id}));
    assert_eq!(fetched["id"], id);
    let storage = call(&mut server, 6, "memory_storage", json!({}));
    assert_eq!(storage["healthy"], true);
    let stats = call(&mut server, 7, "memory", json!({"action":"stats"}));
    assert_eq!(stats["memories"], 1);
}

#[test]
fn errors_are_reported_in_band_and_notifications_produce_no_line() {
    let mut server = McpServer::new(Database::open(":memory:").unwrap(), Config::default());
    let line = json!({"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"memory","arguments":{"action":"nope"}}}).to_string();
    let response: Value = serde_json::from_str(&server.handle_line(&line).unwrap()).unwrap();
    assert_eq!(response["result"]["isError"], true);
    assert!(
        response["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("unknown action")
    );
    assert!(
        server
            .handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
            .is_none()
    );
}
