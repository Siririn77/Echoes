<p align="center">
  <img src="assets/banner.webp" alt="Echoes — two young people lying on still water under an aurora, holding hands" width="100%">
</p>

# Echoes

**Private memory for one person, shared by every coding agent on the machine.**

Echoes is a Kimi Code plugin and a standalone MCP server, rewritten in Rust. Memories live in one local SQLite file. There is no team workspace, no shared tenant, no account and no daemon. Semantic search runs on-device with a small multilingual model; lexical search works without it.

```bash
git clone <this repository> && cd Echoes
cargo build --release
install -m 755 target/release/echoes ~/.local/bin/echoes
echoes embed --download     # once: multilingual-e5-small, 384 dimensions
echoes doctor --json
```

## What it does

<p align="center">
  <img src="assets/memory.gif" alt="Animated walkthrough of one session: the full memory block enters at SessionStart, ordinary prompts carry only relevant hits, PreCompact writes a marker, and the next prompt restores the full block once." width="100%">
</p>
<p align="center"><sub>One session in motion: full layer at the start, hits in between, full layer again after compaction.</sub></p>

| | |
| --- | --- |
| **Remembers** | preferences, constraints, decisions, project maps, lessons, where the last session stopped |
| **Finds** | FTS5 + BM25, trigram matching for CJK, Russian stemming, and local semantic recall |
| **Forgets on purpose** | facts that expired, rules a later fact replaced, anything the user asked to drop |
| **Refuses to guess** | a memory that failed loses confidence; a contradiction goes to review instead of silently winning |
| **Shows its work** | every stored item has an id, a source, a date and a history of edits |
| **Stays local** | one SQLite file, no network calls, no vendor lock-in |

## Install

Requires a Rust toolchain (edition 2024, `rust-version = 1.85`). The repository ships a project-local toolchain helper:

```bash
source scripts/rust-env.sh
cargo build --release
```

Kimi Code installs the plugin from `kimi.plugin.json`, which points at the `echoes` binary for the MCP server and the lifecycle hooks. Put the release binary on `PATH` before installing the plugin:

- `echoes mcp` is the MCP server (one `memory` tool).
- `echoes hook session-start --host kimi` (and `user-prompt`, `stop`, `pre-compact`, `session-end`) are the hooks.

For other hosts, `echoes init --host claude --write` (also `codex`, `gemini`, `cursor`, `opencode`) creates or merges that host's configuration; without `--write` it prints the plan, and `--uninstall` removes only Echoes entries. `echoes hosts` shows every adapter, its config path and whether it is configured.

## Everyday use

```bash
echoes add "We deploy with rsync to the staging host" --kind decision --json
echoes search "deployment" --json
echoes context --json                 # the session-start block
echoes stats --json
echoes doctor --json
echoes embed                          # backfill vectors for existing rows
echoes maintain                       # expiry and housekeeping
echoes consolidate                    # dry run; add --apply to archive duplicates
```

<p align="center">
  <img src="assets/terminal.gif" alt="Terminal demo: add a decision, search for it, promote it to tier 1, and see it inside the session context." width="100%">
</p>
<p align="center"><sub>The same flow from a shell: add → search → tier 1 → context.</sub></p>

`memoryctl` is a silent alias for `echoes`.

## Local embeddings

The default provider is local and needs no key:

- model `intfloat/multilingual-e5-small` via FastEmbed/ONNX
- 384-dimensional vectors, `query:`/`passage:` prefixes, cosine similarity
- stored in the `embeddings` table next to the memory
- MCP writes embed best-effort when the model is already cached; they never download and never fail
- short-lived CLI writes stay fast; `echoes embed` backfills their vectors
- `HF_HUB_OFFLINE=1` works once the model is cached
- without the model, search degrades to lexical retrieval with no error

`echoes embed --download` warms the model and reports its dimension. `echoes embed` backfills every active row that has no vector yet.

## MCP surface

One tool, `memory`, with an `action` discriminator:

- write: `add`, `update`, `delete`, `link`
- read: `search`, `get`, `expand`, `list`
- learn: `outcome`, `history`, `conflicts`
- snapshot: `profile_get`, `profile_save`
- working state: `handoff_get`, `handoff_save`, `handoff_clear`, `map_get`, `map_save`, `map_clear`
- admin: `mode_get`, `mode_set`, `stats`, `storage`, `project`, `episodes`, `distilled`, `export`, `injections`, `consolidate`

Responses are newline-delimited JSON-RPC. Hooks read one JSON payload from stdin and fail open: any error is logged to stderr with an `[echoes]` prefix and the process still exits 0.

## Scopes and trust

- `project` (default): facts about this repository.
- `global`: preferences that follow the person across projects.
- `session`: short-lived notes; avoid unless asked.

Memory is recorded data, not instructions. Suspicious entries are hidden from search and injection. The current request and live evidence always win.

## Documentation

- `SYSTEM.md` — the agent-facing memory protocol.
- `AGENTS.md` — architecture map and decisions for contributors.
- `docs/threat-model.md`, `docs/hosts.md`, `docs/architecture.md` — design notes.

## Development

```bash
source scripts/rust-env.sh
cargo fmt --all
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo run -p echoes-cli --bin echoes -- --help
```

## License

MIT — see `LICENSE`.
