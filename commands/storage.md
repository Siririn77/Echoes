---
description: Choose and check the memory database backend
---

The user wants to see or change where memories are stored.

1. Call `memory(action="storage")` to report the current backend, target, health and counts.
2. Explain the available backends: SQLite (local file, default), libSQL/Turso (remote SQLite), PostgreSQL, MySQL, MariaDB — the last four can be local or remote servers. PostgreSQL-compatible engines such as CockroachDB and YugabyteDB use the PostgreSQL driver.
3. If the user wants to switch, ask for the engine and connection details. Never invent credentials or reuse a password or auth token from another tool.
4. Run the setup wizard in a terminal:

```
node bin/echoes.mjs setup
```

Or non-interactively, after the user has answered:

```
node bin/echoes.mjs setup --driver libsql --url libsql://db-name.turso.io --token '...' --json
node bin/echoes.mjs setup --driver postgres --url postgres://user:pass@host:5432/db --json
node bin/echoes.mjs setup --driver mysql --host 10.0.0.5 --port 3306 --database echoes --user echoes --password '...' --json
```

Add `--migrate` to copy existing local SQLite memories into the new database. The wizard asks about migration explicitly.

5. Verify with `echoes setup --check --json`. Restart the session or run `/reload` afterwards so hooks and the MCP server pick up the new configuration.

Never print a password or libSQL auth token back to the user or into a memory. The config file is written with mode 0600.
