# Changelog

## Unreleased — Rust rewrite

### Changed

- **The implementation is Rust.** Nine crates replace the Node runtime; `bin/`, `lib/`,
  `server/`, `hooks/`, `test/`, the npm manifests and the Node benchmark harness are gone.
  The `echoes` binary serves the CLI, the MCP transport and the hooks.
- **Single-user only.** Team workspaces, roles, shared visibility and `workspace_*`
  actions are removed. The schema keeps the old columns for compatibility, but the
  public surface no longer offers them.
- **Local embeddings by default.** `multilingual-e5-small` runs through FastEmbed/ONNX,
  stores 384-dimensional vectors in SQLite and adds a cosine arm to hybrid search.
  MCP writes embed when the model is cached; CLI writes stay fast and are backfilled by
  `echoes embed`. Without the model search degrades to FTS5, stemming and CJK grams.
- **SQLite is the only storage backend.** libSQL, PostgreSQL, MySQL and MariaDB adapters
  are not implemented in this port.

### Added

- `echoes init --host claude|codex|gemini|cursor|opencode [--write|--uninstall]` installs
  and removes lifecycle adapters: it renders each host's hooks and MCP entry, merges them
  into the existing config without touching foreign entries, replaces legacy Node hooks,
  and uninstalls only Echoes entries. `echoes hosts` lists every adapter, its config path
  and whether it is configured.
- `cargo run -p echoes-bench` — deterministic multilingual lexical benchmark with
  recall@1, recall@5 and MRR.
- Links, episodes, injections, consolidation, expiry, backup and pruning are implemented
  in `echoes-store` and exposed through both the CLI and the `memory` tool.
