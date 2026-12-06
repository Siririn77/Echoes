---
name: echoes-storage-setup
description: Choose a memory database backend during plugin installation or when the user wants to move memory to libSQL/Turso, PostgreSQL, MySQL, MariaDB or another SQLite file. Also use when the agent sees <memory_setup_required> or <memory_storage_error>.
---

# Echoes storage setup

The plugin supports five backends:

- **SQLite** — one local file, zero configuration, the default.
- **libSQL/Turso** — remote SQLite via `libsql://`, `https://` or a local `file:` URL; needs the `@libsql/client` package.
- **PostgreSQL** — remote or local server, needs the `pg` package; also works with PostgreSQL-compatible engines such as CockroachDB and YugabyteDB.
- **MySQL** — remote or local server, needs the `mysql2` package; managed services such as PlanetScale work through their connection URLs.
- **MariaDB** — same driver as MySQL, treated as a separate choice for clarity.

The chosen backend is the single source of truth: there is no background sync between backends.

## Installing: always ask first

When the plugin is installed or the first session starts, check the storage state:

```
node bin/echoes.mjs setup --status --json
```

If `configured` is `false`, or the context contains `<memory_setup_required>`, ask the user before saving anything:

> Which database should Echoes use: SQLite (local file), libSQL/Turso, PostgreSQL, MySQL or MariaDB?

Ask one question, list all five options, and wait for the answer. Do not pick a default on the user's behalf, even though SQLite keeps working in the meantime.

Then ask the workspace question, or mention that the wizard asks it first:

> Single-user memory, or a team workspace shared with other people?

For a team workspace also ask for the user's name, the team name and the role (`admin`, `member` or `reader`). Never invent these values.

## After the user answers

Use a terminal command, not a memory tool. Never paste a password into chat if the user can enter it themselves; prefer the interactive wizard:

```
node bin/echoes.mjs setup
```

The wizard asks for the workspace mode (single or team, with user, team and role), the backend, connection method (URL or host/port/user/password), SSL, and whether to import existing SQLite memories. Passwords are read without echo.

For non-interactive use after the user has provided details:

```
node bin/echoes.mjs setup --driver sqlite --workspace single --user alex --json
node bin/echoes.mjs setup --driver sqlite --workspace team --user alex --team acme --role member --json
node bin/echoes.mjs setup --driver libsql --url 'libsql://db-name.turso.io' --token '...' --json
node bin/echoes.mjs setup --driver libsql --url 'file:/path/to/memory.db' --json
node bin/echoes.mjs setup --driver postgres --url 'postgres://user:pass@host:5432/db' --json
node bin/echoes.mjs setup --driver mysql --host 10.0.0.5 --port 3306 --database echoes --user echoes --password '...' --json
node bin/echoes.mjs setup --driver mariadb --url 'mariadb://user:pass@host:3306/db' --json
```

Add `--migrate` only when the user wants the existing local SQLite memories copied into the new database. The wizard asks this question explicitly; non-interactive mode defaults to no migration.

## Verification

```
node bin/echoes.mjs setup --check --json
node bin/echoes.mjs storage --json
```

Both must report `ok: true` / `healthy: true`. Then start a new session or run `/reload`, because hooks and the MCP server are separate processes that read the config at startup.

## Personality snapshot

Once storage is ready, offer the profile questionnaire: run `/echoes:profile` or ask the six questions and save the answers with `memory(action="profile_save", user=…, agent=…, workstyle=…)`. The snapshot is stored as global, pinned, protected memories and injected at every session start. It is not storage configuration, so the user can fill it or update it later.

## Troubleshooting

- `ECONNREFUSED` — wrong host/port or the server is down.
- `28P01` / `ER_ACCESS_DENIED_ERROR` — wrong user or password.
- `3D000` / `ER_BAD_DB_ERROR` — the database does not exist; create it first or choose another name.
- `needs the "@libsql/client" package` — run `npm install` in the plugin directory, then `/plugins install` again.
- `needs the "pg" package` or `needs the "mysql2" package` — run `npm install` in the plugin directory, then `/plugins install` again.
- libSQL auth failures — check the URL and auth token; the token is separate from the URL and is never printed back.
- If a remote server is unreachable, do not silently fall back to SQLite: report the failure and let the user decide.

## Security

- Write credentials only through `echoes setup`; it stores `config.json` with mode 0600.
- Never log, echo, or store a password or libSQL auth token in a memory entry.
- `memory_storage` masks passwords and `authToken` query parameters in its output.
- Environment overrides `ECHOES_DATABASE_URL`, `ECHOES_DRIVER`, `ECHOES_SQLITE_FILE`, `ECHOES_LIBSQL_URL`, `ECHOES_LIBSQL_AUTH_TOKEN` and `ECHOES_HOME` are supported for CI and containers. Legacy `KIMI_MEMORY_*` names still work.
