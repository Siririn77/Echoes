---
name: echoes-storage-setup
description: Choose a memory database backend during plugin installation or when the user wants to move memory to PostgreSQL, MySQL, MariaDB or another SQLite file. Also use when the agent sees <memory_setup_required> or <memory_storage_error>.
---

# Echoes storage setup

The plugin supports four backends:

- **SQLite** — one local file, zero configuration, the default.
- **PostgreSQL** — remote or local server, needs the `pg` package.
- **MySQL** — remote or local server, needs the `mysql2` package.
- **MariaDB** — same driver as MySQL, treated as a separate choice for clarity.

The chosen backend is the single source of truth: there is no background sync between backends.

## Installing: always ask first

When the plugin is installed or the first session starts, check the storage state:

```
node bin/echoes.mjs setup --status --json
```

If `configured` is `false`, or the context contains `<memory_setup_required>`, ask the user before saving anything:

> Which database should Echoes use: SQLite (local file), PostgreSQL, MySQL or MariaDB?

Ask one question, list all four options, and wait for the answer. Do not pick a default on the user's behalf, even though SQLite keeps working in the meantime.

## After the user answers

Use a terminal command, not a memory tool. Never paste a password into chat if the user can enter it themselves; prefer the interactive wizard:

```
node bin/echoes.mjs setup
```

The wizard asks for the backend, connection method (URL or host/port/user/password), SSL, and whether to import existing SQLite memories. Passwords are read without echo.

For non-interactive use after the user has provided details:

```
node bin/echoes.mjs setup --driver sqlite --json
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

## Troubleshooting

- `ECONNREFUSED` — wrong host/port or the server is down.
- `28P01` / `ER_ACCESS_DENIED_ERROR` — wrong user or password.
- `3D000` / `ER_BAD_DB_ERROR` — the database does not exist; create it first or choose another name.
- `needs the "pg" package` or `needs the "mysql2" package` — run `npm install` in the plugin directory, then `/plugins install` again.
- If a remote server is unreachable, do not silently fall back to SQLite: report the failure and let the user decide.

## Security

- Write credentials only through `echoes setup`; it stores `config.json` with mode 0600.
- Never log, echo, or store a password in a memory entry.
- `memory_storage` masks passwords in its output.
- Environment overrides `ECHOES_DATABASE_URL`, `ECHOES_DRIVER`, `ECHOES_SQLITE_FILE` and `ECHOES_HOME` are supported for CI and containers. Legacy `KIMI_MEMORY_*` names still work.
