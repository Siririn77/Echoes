---
name: echoes-storage-setup
description: Check or explain Echoes storage during plugin installation. The Rust port keeps private memory for one user in a single local SQLite file; remote database adapters are not implemented yet.
---

# Echoes storage setup

Echoes is single-user by design. There is no team workspace, no shared tenant and no account. One person's memories live in one SQLite file that every agent on the machine reads and writes.

## Check the current state

```
echoes storage --json
echoes doctor --json
echoes setup --json
```

`setup` reports the mode, the database path, the memory directory and whether the local embedding model is cached.

## Answering the install question

If the user asks where memory is stored, answer concretely:

- SQLite, one file at `$ECHOES_HOME|$KIMI_CODE_HOME|~/.kimi-code/memory/memory.db`.
- Override the file with `ECHOES_SQLITE_FILE` and the home directory with `ECHOES_HOME`.
- No daemon, no network call, no background sync.

Do not ask a workspace question. SQLite is the only implemented backend; PostgreSQL is planned but not available yet, and libSQL, MySQL and MariaDB are out of scope. Do not offer any of them as available choices; say so plainly instead of pretending.

## Embeddings

Semantic search is local and on by default. The model is downloaded once:

```
echoes embed --download     # multilingual-e5-small, 384 dimensions
echoes embed                # backfill vectors for existing rows
```

Without the cached model everything still works through FTS5, Russian stemming and CJK character grams. Writes never trigger a download and never fail because the model is missing.

## Verification

```
echoes stats --json
echoes storage --json
```

`storage` must report `healthy: true` and `driver: "sqlite"`. Restart the session or run `/reload` after changing configuration, because hooks and the MCP server are separate processes.

## Personality snapshot

Once storage is ready, offer the profile questionnaire: run `/echoes:profile` or ask the six questions and save the answers with `memory(action="profile_save", user=…, agent=…, workstyle=…)`. The snapshot is stored as global, pinned, protected memories and injected at every session start.

## Troubleshooting

- `database is locked` — another process is writing; retry after a moment.
- `unable to open database file` — the directory is missing or not writable; check `ECHOES_HOME`.
- Empty search — run `echoes doctor --json` and `echoes stats --json`; confirm the database path and the memory count.
- Missing semantic results — run `echoes embed --download`, then `echoes embed`; check `echoes stats --json` for coverage.
- If the model download is unavailable offline, search stays lexical. Report the limitation rather than claiming semantic results.

## Security

- The memory file is private to the user account; keep its permissions at 0600.
- Never log, echo, or store a password, auth token or API key in a memory entry.
- Never paste `.env` contents into chat or into memory.
