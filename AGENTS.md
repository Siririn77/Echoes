# Echoes — Rust 2024 + rusqlite + FastEmbed

Run: `source scripts/rust-env.sh && cargo run -p echoes-cli --bin echoes -- --help`
Test: `cargo test --workspace` · Lint: `cargo clippy --workspace --all-targets -- -D warnings` · Build: `cargo build --release`

Echoes is private memory for one person: a Kimi Code plugin and a standalone MCP server. One SQLite file, no team workspace, no daemon, local embeddings.

## Map

- `crates/echoes-domain/` — memory types, config with deep merge, paths and project identity, text normalization, Russian stemming, CJK grams, Dice, gist, redaction, delimiters, IDs, ISO time; tests: `cargo test -p echoes-domain`
- `crates/echoes-store/` — SQLite schema v10, migrations, FTS5 and trigram tables, CRUD, typed slots, tiers, audit events, links, episodes, injections, consolidation, expiry; test: `cargo test -p echoes-store --test sqlite`
- `crates/echoes-search/` — hybrid ranking: BM25, trigram/CJK, Dice fallback, identifiers, RRF, cosine arm; test: `cargo test -p echoes-search`
- `crates/echoes-embed/` — FastEmbed `multilingual-e5-small`, E5 prefixes, base64 vectors, chunking, backfill, best-effort write embedding; test: `cargo test -p echoes-embed`
- `crates/echoes-context/` — session-start block (tier 1 full, map, tier 2 gists, handoff) and prompt hits: escaping, stable order; test: `cargo test -p echoes-context`
- `crates/echoes-hosts/` — host registry, payload normalization and envelopes for Kimi/Claude/Codex/Gemini/Cursor/OpenCode, plus config render/merge/write/uninstall under `adapters/`; test: `cargo test -p echoes-hosts`
- `crates/echoes-mcp/` — newline-delimited JSON-RPC, one `memory` tool; exercised by `cargo test -p echoes-cli --test cli`
- `crates/echoes-cli/` — `echoes` and `memoryctl` binaries, every subcommand, MCP transport, hooks, lifecycle; test: `cargo test -p echoes-cli --test cli`
- `crates/echoes-bench/` — deterministic lexical benchmark: fixed multilingual corpus, recall@1/5 and MRR; run: `cargo run -p echoes-bench`
- `skills/`, `commands/`, `locales/` — plugin surface pinned by `kimi.plugin.json`
- `docs/` — Rust design notes: architecture, backends, hosts, distribution, threat model
- `scripts/` — `rust-env.sh`, the project-local toolchain activator

## Decisions

- Rust workspace, edition 2024 — one static binary, no Node runtime.
- `rusqlite` with bundled SQLite — no system library and identical behavior on every host.
- Single-user only; team/workspace API removed — the owner chose personal memory, and visibility columns stay only for schema compatibility.
- One memory model: `scope` (global/project/session) and `tier` (1 session, 2 recall) are per-entry axes, never modes; `projectMap` toggles map injection. No profile switch, no parallel context pipeline.
- Tier 1 is injected in full and never evicted; tier 2 is a gist of at most 150 characters plus search/expand — importance ranks but never promotes.
- Hard limits: 100 tier 1 entries, 200 tier 2 entries, body at most 400 characters for both tiers (map/handoff/profile slots exempt), tier 2 gist at most 150; writes past a limit are rejected with a clear error.
- Local embeddings are the default provider and enabled by default — no API key, no network at query time; MCP writes embed only when the model is cached; CLI writes are backfilled explicitly.
- `local:intfloat/multilingual-e5-small:v1` as the model id — 384 dimensions, multilingual, small enough to run on CPU.
- Search is hybrid with RRF — FTS5/BM25 for precision, trigram and Dice for CJK and inflection, cosine as a tie-breaking signal.
- Hooks fail open and record every injected block — a broken hook must never block the host.
- The full memory block is injected at `SessionStart` and once after a compaction, never on every prompt — the `PreCompact` hook writes a marker and the next `UserPromptSubmit` consumes it; ordinary prompts carry only relevant hits.
- The full block serves the function of AGENTS.md and is not duplicated into it; `projectMap` controls the map, which is injected in full up to `projectMapMaxChars` and only when the project already has one — no map means no tags and no nudge, and the agent never creates one on its own.
- Host adapters merge configs idempotently and uninstall only Echoes entries — re-running `init --write` must not duplicate hooks or touch another tool's settings.
- Secrets are redacted and delimiters escaped before storage and injection — stored text cannot forge context tags.
- Typed slots replace in place, one active value per `(scope, key)` — partial unique index in SQLite.
- Consolidation skips opposite-polarity pairs — contradictions belong in review, not in the archive.
- SQLite is the only implemented backend; PostgreSQL is the planned next adapter and is not implemented yet — do not advertise Postgres until it has tests. libSQL, MySQL and MariaDB are out of scope.
- Rejected: Node runtime — cannot guarantee a toolchain on the user's machine.
- Benchmark corpus is inline and tiny — a regression gate, not a research measurement.
- Rejected: remote embedding APIs — the user asked for local embeddings.
- Rejected: team visibility filtering — single-user memory has no audience to filter for.
