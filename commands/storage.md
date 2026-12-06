---
description: Choose and check the memory database backend
---

The user wants to see or change where memories are stored.

1. Call `memory_storage` to report the current backend, target, health and counts.
2. Explain the available backends: SQLite (local file, default), PostgreSQL, MySQL, MariaDB — the last three can be local or remote servers.
3. If the user wants to switch, ask for the engine and connection details. Never invent credentials or reuse a password from another tool.
4. Run the setup wizard in a terminal:

```
node bin/memoryctl.mjs setup
```

Or non-interactively, after the user has answered:

```
node bin/memoryctl.mjs setup --driver postgres --url postgres://user:pass@host:5432/db --json
node bin/memoryctl.mjs setup --driver mysql --host 10.0.0.5 --port 3306 --database kimi --user kimi --password '...' --json
```

Add `--migrate` to copy existing local SQLite memories into the new database. The wizard asks about migration explicitly.

5. Verify with `memoryctl setup --check --json`. Restart the session or run `/reload` afterwards so hooks and the MCP server pick up the new configuration.

Never print the password back to the user or into a memory. The config file is written with mode 0600.
