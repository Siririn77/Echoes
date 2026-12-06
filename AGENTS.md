# AGENTS.md

Echoes is a Kimi Code plugin and standalone MCP server that gives coding agents persistent memory. Memories live in SQLite (default), libSQL/Turso, PostgreSQL, MySQL or MariaDB and are injected back into context by lifecycle hooks.

## Commands

```bash
npm test              # node scripts/run-tests.mjs (finds test/*/*.test.mjs; files run in parallel)
npm run test:parallel # explicit 4-file concurrency cap
npm run test:serial   # one file at a time for debugging shared-state failures
npm run verify        # scripted smoke checks: manifest, hooks, Chinese search, MCP, CLI, libSQL
npm run test:remote   # adapter scenarios; Docker starts pg/mysql/mariadb, other backends are env-gated
npm run test:hosts    # generated host configs and per-host hook envelopes
npm run bench         # deterministic retrieval benchmark; bench:write regenerates results
npm run pack:check    # npm tarball contents
node bin/echoes.mjs setup --status --json
node bin/echoes.mjs storage --json
node bin/echoes.mjs doctor --json
node bin/echoes.mjs history --json
node bin/echoes.mjs scan --json
node bin/echoes.mjs hosts --json
node bin/echoes.mjs init --host claude --json
node bin/echoes.mjs help   # authoritative list of every subcommand and flag
```

There is no build, lint or format step, and no runtime dependency for the default SQLite path. `@libsql/client`, `pg` and `mysql2` are optional imports loaded only by their adapters.

CLI subcommands live in one switch in `bin/echoes.mjs`: `setup`, `storage`, `doctor`, `mode`, `workspace`, `scan`, `list`, `search`, `get`, `add`, `edit`, `delete`, `stats`, `efficiency`, `profile`, `handoff`, `map`, `conflicts`, `outcome`, `export`, `import`, `log`, `history`, `injections`, `consolidate`, `backup`, `maintain`, `vacuum`, `help`. Whimsy aliases (`embrace`, `letgo`, `whoami`, `baton`, `pulse`, `remember`, `whisper`, `story`, `confess`) map onto those commands; add aliases in the same dispatch table, not as new logic.

CI is `.gitlab-ci.yml`: `unit` runs `npm test` and `npm run verify` on `node:22`, `unit:node20` repeats them on `node:20` to exercise the libSQL SQLite fallback, `remote:*` jobs start Postgres/MySQL/MariaDB service containers with `ECHOES_TEST_DOCKER=0`, and libSQL/CockroachDB/YugabyteDB jobs are env-gated and `allow_failure`. `.github/workflows/ci.yml` covers Node 20/22 on Linux, macOS and Windows. Keep all green before pushing.

## Layout

```
bin/echoes.mjs          CLI entry; bin/memoryctl.mjs is a silent alias; bin/hook.mjs dispatches host hooks
hooks/                  SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd
server/mcp.mjs          newline-delimited JSON-RPC MCP transport
server/tools.mjs        single `memory(action=...)` tool: ACTION_MAP, HANDLERS, TOOLS schema
lib/store.mjs           CRUD, slots, supersede, audit events, stats, import/export
lib/search.mjs          hybrid rank: FTS/BM25 + trigram + character-gram scan
lib/graph.mjs           link-based ranking signal: confirmed-neighbour support, scope-aware
lib/inject.mjs          builds <memory_context> blocks for hooks
lib/workspace.mjs       single/team identity, visibility, roles and personal slots
lib/hosts.mjs           host registry, payload normalization, per-host envelopes and config generation
lib/embeddings.mjs      optional embedding provider, vector storage and semantic helpers
lib/scope.mjs           global / project / session scope rules and enums
lib/text.mjs            normalization, tokenization, CJK, Russian stemming, Dice similarity
lib/sanitize.mjs        secret redaction, delimiter escaping, content hashing
lib/extract.mjs         heuristic auto-capture rules
lib/feedback.mjs        RU/EN/ZH correction detection for the prompt hook
lib/transcript.mjs      Kimi/Claude transcript tail parser; ignores injection messages
lib/evidence.mjs        deterministic failure signals, repeated prompts, nudge dedup
lib/profile.mjs         personality snapshot slots, save/read helpers, session nudge
lib/handoff.mjs         project session handoff slot, TTL/stale, compose/clear
lib/conflicts.mjs       contradiction pairs, explicit links and review report
lib/project-map.mjs     compact project map slot, stale handling, update nudge
lib/history.mjs         audit events with field-level before/after diffs
lib/doctor.mjs          health report: schema, permissions, profile, handoff, map, backups
lib/mode.mjs            memory/sovereign presets, mode block and status
lib/repo-scan.mjs       repository inventory: files, key entries, git history and hotspots
lib/episodes.mjs        raw session episode capture and distillation markers
lib/maintenance.mjs     expiry, decay, archive, dedupe, backups, prune, gist backfill
lib/efficiency.mjs      token, recall, gist and link metrics for the efficiency report
lib/config.mjs          DEFAULT_CONFIG and config read/write helpers
lib/db.mjs              re-export facade for lib/db plus id/timestamp helpers
lib/paths.mjs           home dir, SQLite/config paths, git project identity
lib/db/index.mjs        openDatabase / probeStorage / storageStatus facade
lib/db/config.mjs       env/config resolution into a storage spec
lib/db/schema.mjs       dialect-aware tables, indexes, FTS, additive columns
lib/db/sqlite.mjs       node:sqlite adapter with a libSQL fallback (FTS5 + trigram, VACUUM INTO)
lib/db/libsql.mjs       libSQL/Turso adapter (SQLite dialect, optional FTS, VACUUM INTO for file:)
lib/db/postgres.mjs     pg adapter (advisory-lock schema init where supported)
lib/db/mysql.mjs        mysql2 adapter (MySQL + MariaDB)
lib/db/setup.mjs        setup wizard backend, SQLite migration
lib/db/sql.mjs          ?-placeholder conversion, statement splitting, dialect helpers
skills/                 plugin skills: memory/SKILL.md, setup/SKILL.md
commands/               eighteen slash-command markdown files (map, embrace, reflect, ...)
locales/                en-US, ru-RU, zh-CN interface strings and tryPrompts
bench/                  deterministic corpus, metrics and generated results
assets/                 banner, illustrations, logo and social preview
docs/                   host, benchmark, distribution and threat-model notes
test/                   node:test suites by area (see Tests)
scripts/                verify.mjs, test-remote.mjs, test-hosts.mjs, run-tests.mjs, pack-check.mjs, test-helpers.mjs
SYSTEM.md               agent-facing memory protocol (max 32 KiB, enforced by tests)
kimi.plugin.json        plugin manifest: hooks, MCP server, locales, interface
.gitlab-ci.yml          unit (node:22) and remote database CI jobs
```

Plugin surface is pinned by `test/manifest/manifest.test.mjs`: five hooks in the order `SessionStart`, `UserPromptSubmit`, `Stop`, `PreCompact`, `SessionEnd`; exactly eighteen command files (each needs a `description:` front-matter field); `skills/` with `memory` and `setup`; three locales whose `longDescription` must mention libSQL; a single `memory` MCP tool; and `SYSTEM.md` under 32 KiB. Change the test deliberately when the surface changes.

## Architecture rules

- **Storage adapter contract.** Every adapter exposes `driver`, `dialect`, `capabilities {fts, backup, quickCheck, serverBackup}`, `all/get/run/exec/transaction/prepare`, and `info/backup/maintain/quickCheck/close`. Write SQL with `?` placeholders; PostgreSQL is converted by `convertPlaceholders`. `prepare(sql)` returns `{ all, get, run }` taking spread params.
- **Dialect differences live in `lib/db/schema.mjs` and `lib/db/sql.mjs`.** MySQL has no `CREATE INDEX IF NOT EXISTS` and uses a stored generated column for the active-slot unique key; SQLite and libSQL use a partial unique index, and SQLite uses FTS5 triggers. libSQL reuses the SQLite schema but detects whether the host supports FTS5 and falls back to the `LIKE` + character-gram path. Add migration columns to `MEMORY_COLUMNS` so every adapter's `ensureColumns` picks them up; bump `SCHEMA_VERSION` for structural changes.
- **Feature detection, not driver checks,** for search: SQLite and local libSQL have `capabilities.fts`; remote backends without FTS use a `LIKE`/`ILIKE` prefilter plus character-gram scoring and therefore rank differently.
- **Graph is a ranking signal, not context.** `lib/graph.mjs` (`graphSupport`) counts confirmed neighbours over `links` (`relates_to`, `derived_from`, `supersedes`; never `contradicts`) within the visible scope, where confirmed means `success_count > 0`, `pinned` or `protected`. `searchMemories` applies a capped +12% boost to the top 80 candidates behind `config.graphBoost`. Never inject the neighbourhood as a separate block; `idx_links_dst` backs reverse traversal.
- **PostgreSQL-compatible engines** (CockroachDB, YugabyteDB) reuse the `postgres` adapter. `withSchemaLock` in `lib/db/postgres.mjs` tolerates missing `pg_advisory_lock`/`hashtext` and permission errors; partial unique indexes are optional, with typed-slot uniqueness still enforced in `lib/store.mjs`.
- **Scopes** are strings: `global`, `project:<projectId>`, `session:<sessionId>`. Use `resolveScope`/`scopeMatches`; never build them by hand.
- **IDs and timestamps**: memories are `M:` + 12 hex chars, episodes `E:` + 12 hex chars, timestamps are ISO strings. Use `newMemoryId`, `newEpisodeId`, `nowIso`.
- **Hooks fail open.** Read stdin, parse JSON, wrap everything in try/catch, log to stderr with an `[echoes]` prefix, always `process.exit(0)`, and emit context only as `{"hookSpecificOutput":{"additionalContext":"..."}}`.
- **MCP server** is a single process with a lazy shared database promise; responses are one JSON object per line. One tool, `memory`, dispatches on its `action` through `ACTION_MAP` in `server/tools.mjs`; `callTool` also accepts legacy `memory_*` names for the CLI and older callers, but `tools/list` advertises only `memory`. Add an action to `ACTION_MAP` and reuse the matching handler.
- **Injection is recorded, trusted-data-only.** Call `recordInjection`; skip `suspicious` rows unless `config.injectSuspicious`; escape memory titles/bodies with `escapeMemoryDelimiters` so stored text cannot forge context tags.
- **Writes go through `addMemory`/`updateMemory`.** They redact secrets, hash content, dedupe by hash, enforce one active typed slot per `(scope, key)`, flag suspicious text, and append `events`. Do not bypass them in new code.
- **Outcome learning is agent-driven and local.** `recordOutcome` tracks `success_count`/`failure_count`, adjusts confidence and (for non-protected, non-pinned rows) importance, and appends `outcome_*` events. `protected` rows skip decay, archival and automatic consolidation. Durable corrections use `kind: 'lesson'`; reusable workflows use `kind: 'procedure'`; hooks only detect signals and inject `<memory_feedback>` or reflection nudges. `lib/feedback.mjs` catches correction phrasing, while `lib/evidence.mjs` turns structured tool errors, exit codes, failing test summaries and repeated prompts into a failure-evidence nudge, deduplicated per session by hash in `meta`. Reflection itself runs through `/echoes:reflect`, not a background daemon.

- **Personality snapshot.** Profile sections are global memories with slot keys `profile.user`, `profile.agent` and `profile.workstyle`, saved through `lib/profile.mjs` (`saveProfile`) with `pinned`, `protected`, importance 0.95 and `trust: user`. `profileStatus` reports missing sections; `SessionStart` emits `<memory_profile_required>` while incomplete unless `profileNudge` is false. Read and save through `memory(action="profile_get"|"profile_save")`; do not hand-build the slot keys.
- **Session handoff.** `lib/handoff.mjs` owns the project-scoped `session.handoff` slot: TTL, staleness, compose/clear. `buildSessionStartContext` injects it as `<session_handoff>` last, after the stable blocks, and excludes it from the normal secondary list. Save through `memory(action="handoff_save")`; never duplicate the slot.
- **Project map.** `lib/project-map.mjs` owns the project-scoped `project.map` slot: compact map, staleness, update nudge. It is pinned and protected, injected after `<main_memories>` as `<project_map>`, and excluded from the normal secondary list. `Stop` emits `<project_map_update>` when `Edit`/`Write`/`MultiEdit` touches a code or config path. Save through `memory(action="map_save")`; keep it under the configured cap.
- **Gists and injection order.** `lib/text.mjs` derives a one-sentence `gist` for bodies over about 200 characters (80 for CJK); `addMemory`/`updateMemory` store it, and `buildSessionStartContext` injects the gist instead of the body unless the row is `protected` or `gistInjection` is false. Block order is stable-first: `<main_memories>`, `<project_map>`, `<secondary_memories>`, `<session_handoff>`; injected attributes carry no timestamps so the prefix stays cacheable. Session-start IDs are excluded from prompt injection, and prompt IDs are deduplicated per session window.
- **History and doctor.** `lib/history.mjs` parses `events` into field-level diffs; `lib/doctor.mjs` aggregates connection, schema, permissions, profile, handoff, map, backups, failed memories and raw episodes. `echoes doctor` is the operator entry point.
- **Efficiency and gists.** `lib/efficiency.mjs` derives token, recall, gist and link metrics from `injections` and memory counters; `echoes efficiency` prints them. `backfillGists` in `lib/maintenance.mjs` fills legacy `gist` columns for long bodies without touching `updated_at`, and is explicit (`echoes maintain --gists`) rather than part of `runMaintenance`, so opening a large database never pays for a full scan.
- **Modes.** `lib/mode.mjs` defines the `memory` and `sovereign` presets. Hooks call `applyMode(loadConfig())` before behavior; `memory` disables auto-capture, evidence/confirmation and profile/map nudges and shrinks budgets, while `sovereign` is the default full behavior. `SessionStart` injects `<memory_mode>`; config writes go through `writeConfig`.
- **Workspaces.** `lib/workspace.mjs` resolves identity from `ECHOES_WORKSPACE|USER|TEAM|ROLE` or `config.json` (`workspaceMode`, `userName`, `teamName`, `userRole`, `workspaceConfigured`). `single` leaves behavior unchanged; `team` adds `owner`, `team_id` and `visibility` to every write, filters reads through `visibilityWhere`, and enforces `canWrite` roles (`admin` all, `member` own and shared but no removals of others', `reader` none). Personal slots are suffixed per user (`profile.user.<user>`, `session.handoff.<user>`); `project.map` is shared. `claimLegacyMemories` moves `local` rows to the first team user. `SessionStart` emits `<memory_workspace_required>` until the mode is chosen.
- **Hosts.** `lib/hosts.mjs` owns the adapter registry for `kimi`, `claude`, `codex`, `gemini`, `cursor` and `opencode`. Hooks call `readHookPayload(event)` and `emitHookOutput(host, event, text)`; never hand-build another host's envelope. `bin/hook.mjs <event> --host <id>` is the stable entry point generated configs use, and it sets `ECHOES_HOST`. Detection order is explicit env, payload markers, environment markers, then `kimi`. Claude/Codex use `hookSpecificOutput{hookEventName,additionalContext}`; their Stop uses top-level `{decision:"block",reason}`. Gemini uses `additionalContext` and `{decision:"deny",reason}` for AfterAgent. Cursor uses `additional_context` for sessionStart and `followup_message` for stop, and cannot inject prompt context. OpenCode V2 is a generated plain-object plugin (`{id,setup}`) that shells out to `bin/hook.mjs` and mutates `event.system`; its idle hook is experimental. `echoes init` only prints by default; `--write` merges JSON idempotently, preserves unrelated keys, and never rewrites Codex `config.toml` or JSONC. Adding a host means a registry entry, a config renderer, a test, and a docs row.
- **Embeddings.** `lib/embeddings.mjs` is opt-in and dependency-free: Ollama `/api/embed` or an OpenAI-compatible `/v1/embeddings`, JSON vectors in the `embeddings` table (schema v7), cosine rerank inside `searchMemories` behind `embeddings.enabled`. Writes call `embedMemoryBestEffort` after commit; failures never fail the write. Providers time out and fall back to lexical retrieval. `echoes embed` backfills; `echoes efficiency` reports coverage. Do not make embeddings required for core memory.
- **Benchmarks and packaging.** `bench/` is deterministic and must stay so: it seeds an in-memory database, runs `searchMemories` with `embeddings:false` for the lexical baseline, and optionally repeats with embeddings. `bench/results` is generated; regenerate with `npm run bench:write` when ranking changes. `scripts/pack-check.mjs` pins the published tarball contents; `scripts/run-tests.mjs` finds test files so `npm test` works on Windows.
- **Contradictions.** `lib/conflicts.mjs` reports explicit `contradicts` links and possible opposite-polarity pairs. Resolution is explicit: `memory(action="update", supersedes=[...])`, or `memory(action="link", relation="contradicts")`; protected rules require user confirmation.
- **Confirmation and redaction.** `lib/feedback.mjs` detects confirmation phrases alongside corrections; `lib/sanitize.mjs` covers token families and a conservative entropy check. Add new secret shapes with tests.

## Conventions

- ESM only (`type: module`), Node >= 20.11 (`import.meta.dirname` is the floor). Use `node:` built-ins; no third-party packages except the three database drivers (`@libsql/client`, `pg`, `mysql2`).
- Style matches the existing code: single quotes, semicolons, 2-space indent, private helpers above exports, early returns, `clamp`/`safeJson` helpers rather than new abstractions.
- Prefer small pure functions in `lib/` over logic inside hooks or the CLI.
- Errors surfaced to users are short imperative sentences; CLI failures print `echoes: <message>` and set `process.exitCode = 1`.
- No comments unless they explain a non-obvious constraint; do not narrate code.

## Tests

- Tests import modules after setting `process.env.KIMI_CODE_HOME` (or `ECHOES_HOME`) to a fresh temp dir. Paths are resolved at call/import time, so never reuse a shared home across tests.
- Use `test/*/*.test.mjs` naming and `node:test` + `node:assert/strict`. `scripts/test-helpers.mjs` provides `tempDir`, `runNode`, `readJsonl`. Suites are grouped by area: `test/lib` (modules), `test/hooks` (real hook scripts), `test/cli` (CLI via `runNode`), `test/server` (MCP JSON-RPC), `test/e2e` (hook-to-injection round trip), `test/maintenance`, `test/perf` (10k-row ranking budget), `test/remote` (Docker/env-gated adapters), `test/manifest` (plugin surface). Node runs files in parallel by default; use `npm run test:serial` for shared-state debugging.
- Hook tests spawn the real script with JSON on stdin; MCP tests feed newline-delimited requests to `server/mcp.mjs`; CLI tests use `runNode`. `test/hooks/stop.test.mjs` exercises transcript parsing, failure evidence, project-map nudges and nudge dedup end to end. `test/lib/{project-map,doctor,history,hosts}.test.mjs` cover the newer slots, diagnostics and host envelopes; `test/hooks/hosts.test.mjs` runs the real hooks through `bin/hook.mjs` for every host, `test/cli/init.test.mjs` pins config generation/uninstall, `test/lib/opencode-plugin.test.mjs` drives the generated plugin with a fake `ctx`/storage, `test/lib/embeddings.test.mjs` uses a local HTTP server, and `test/bench/bench.test.mjs` pins the benchmark corpus and baseline.
- `test/manifest/manifest.test.mjs` pins the exact hook order, eighteen command files, locale requirements, the single `memory` tool schema (including its action enum and size cap), the 32 KiB `SYSTEM.md` cap and the profile/handoff/conflicts/history/map/mode/workspace actions. Update it when the manifest surface intentionally changes.
- Run `npm test` and `npm run verify` before declaring a change done. `ECHOES_SQLITE_BACKEND=libsql npm test` runs the whole suite through the SQLite fallback (CI does this on `node:20`); `test/lib/sqlite-backend.test.mjs` pins the adapter shape. Remote adapter changes need `npm run test:remote` (skips without Docker; `ECHOES_TEST_PG_URL`, `ECHOES_TEST_MYSQL_URL`, `ECHOES_TEST_MARIADB_URL`, `ECHOES_TEST_LIBSQL_URL` + `ECHOES_TEST_LIBSQL_TOKEN`, `ECHOES_TEST_COCKROACH_URL`, `ECHOES_TEST_YUGABYTE_URL` point at existing servers). Local libSQL `file:` is covered by `npm test`.

## Configuration and safety

- Runtime config: `$ECHOES_HOME|$KIMI_CODE_HOME|~/.kimi-code/memory/config.json` (mode 0600) and `memory.db`. Env overrides: `ECHOES_DRIVER`, `ECHOES_DATABASE_URL`, `ECHOES_SQLITE_FILE`, `ECHOES_SQLITE_BACKEND` (`node` or `libsql`), `ECHOES_LIBSQL_URL`, `ECHOES_LIBSQL_AUTH_TOKEN`, `ECHOES_HOME`; legacy `KIMI_MEMORY_*` aliases still work.
- `lib/config.mjs` holds `DEFAULT_CONFIG` (`mode: 'sovereign'`, `workspaceMode: 'single'`, `workspaceConfigured: false`, budgets, retention, `embeddings`). Add new knobs there and read them through `loadConfig()` so mode presets and env overrides stay in one place. `embeddings` is merged key-by-key; keep it that way so partial configs do not lose defaults.
- Never print or store passwords or libSQL auth tokens. Keep the token separate from the URL (config `storage.libsql.authToken` or env), and note that `maskTarget`/`memory_storage` mask credentials and `authToken` query parameters; the setup wizard reads both without echo.
- The SQLite driver (`node:sqlite`) is experimental; its stderr warning is expected. `node:sqlite` exists only on Node 22.5+, so `lib/db/sqlite.mjs` imports it dynamically and opens file databases through `@libsql/client` when it is missing; the adapter still reports `driver: 'sqlite'` and adds `backend: 'libsql'`. `:memory:` requires the native driver. `ECHOES_SQLITE_BACKEND=libsql` forces the fallback for tests.
- Remote backends cannot back up, vacuum or use FTS; report `skipped` rather than pretending. Local libSQL `file:` uses `VACUUM INTO` like SQLite; libSQL/Turso relies on the provider and may lack FTS5, in which case search falls back to `LIKE` + character grams.
- `.tower/` is generated orchestration state and is gitignored; do not edit it by hand. `*.db*` files are ignored.
