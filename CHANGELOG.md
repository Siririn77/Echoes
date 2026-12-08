# Changelog

## 0.28.1 — Map only when initialized

### Changed

- A project without a `project.map` slot gets no map tags and no `project_map_required`
  nudge; the agent never creates a map on its own. `projectMap: off` still hides an
  existing map.

## 0.28.0 — Tiers and session memory

### Added

- `tier` column (schema 10): tier 1 is the standing prompt layer, tier 2 is the recall
  pool. Pinned rows are promoted once; `echoes add --tier`, `echoes tier <id> 1|2` and
  `tier` in the MCP `add`/`update` payloads.
- Tier 1 is injected in full (no gist substitution, no eviction); tier 2 appears as a
  ≤150-character gist under `<secondary_memories>` and expands on demand.
- The full block is delivered at `SessionStart` and once after compaction, not on every
  prompt: `PreCompact` writes a marker and the next `UserPromptSubmit` consumes it.
  Ordinary prompts carry only `relevant-to-request` hits.
- `projectMap: on|off` (`echoes setup --project-map on|off`) controls whether the map is
  injected; scope stays a per-entry axis. A project without a map gets no map tags and no
  `project_map_required` nudge — the agent never creates a map on its own.
- Hard limits: 100 tier 1 entries, 200 tier 2 entries, body ≤400 characters for both
  tiers (map/handoff/profile slots exempt), tier 2 gist ≤150 characters; writes past a
  limit are rejected. Search can return the whole tier 2 pool on demand.
- Semantic candidates: with a query vector, nearest neighbours from the whole embedding
  table seed the candidate set. A Russian question can now reach an English memory.

### Removed

- The `coding | assistant` profile switch and its two context pipelines. One memory
  model remains: `scope` and `tier` are per-entry axes, not modes.
- Two-pass search in the CLI and MCP: lexical first, embeddings only when fewer than
  three hits came back.

### Fixed

- Ranking priors buried relevance: `score` was 0.50·relevance + 0.25·importance +
  0.15·recency, and recency used `last_used_at`, which moves on every prompt injection.
  Twelve pinned rows therefore outranked any memory that actually answered the question.
  Weights are now 0.70/0.12/0.10/0.08 and recency reads `updated_at`. On the 20-query gold
  set: gold@1 9 → 12, gold@5 18 → 19, MRR 0.620 → 0.750.
- `token=`, `passwd=` and `pwd=` secrets were not redacted.
- Two processes opening the same pre-v10 database at once raced on `ALTER TABLE` and one
  died with `duplicate column name: tier`; losing that race is now tolerated.
- `compare_match` was not a total order: banded float comparisons made `sort_by` panic
  (`user-provided comparison function does not correctly implement a total order`) on
  roughly half of the runs for some queries. Fields are quantised into buckets, so the
  relation is transitive by construction.
- Russian FTS had no stemming: query tokens now also match by a trimmed prefix
  (`донорств*`), and the trigram probes include Cyrillic stems.
- Trigram index covered only bodies ≤ 600 chars; it now indexes every body and rebuilds
  the old table on upgrade.

## 0.27.2 — Compact standing map

### Added

- The standing block carries only the head of the project map (`standingMapChars`,
  1200) with `truncated="true"` and `<project_map_hint>`, instead of the full map on
  every prompt. A `<project_map_unread>` nudge asks for `memory(action="map_get")`
  until the full map is read in the session or the map is updated after the last read.
- `map_read` audit entries are written by `SessionStart`, `memory(action="map_get")`
  and `echoes map`.

### Fixed

- `SessionStart` writes `active-project.json`; MCP operations without an explicit
  project id no longer resolve a stale project.

## 0.27.1 — MCP handshake fix

### Fixed

- The MCP server now echoes the client's requested protocol revision instead of
  falling back to `2023-11-05`, which Kimi Code rejects; with no requested revision
  it answers `2025-11-25`. The `memory` tool reconnects on hosts that negotiate a
  newer revision.

## 0.27.0 — Standing memory

### Added

- **Standing memory layer.** In `sovereign` mode the `UserPromptSubmit` hook re-sends the
  pinned rules, the project map and the handoff on every prompt (`purpose="standing"`),
  followed by relevant hits, so memory survives compaction and never depends on the agent
  choosing to search; the block serves the function of AGENTS.md. `promptStanding: false`
  turns it off.

### Changed

- Banner and social preview redrawn; the advertised backends are now SQLite (implemented)
  and PostgreSQL (planned), with libSQL, MySQL and MariaDB out of scope.

## 0.26.0 — Rust rewrite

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
- **SQLite is the only implemented storage backend.** PostgreSQL is the planned next
  adapter and is not written yet; libSQL, MySQL and MariaDB are out of scope for this port.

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
