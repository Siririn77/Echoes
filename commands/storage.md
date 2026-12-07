---
description: Check where memories are stored
---

The user wants to see where memories are stored.

1. Call `memory(action="storage")` to report the target file, schema version, memory count, embedding count and link counts.
2. Explain the current design: one private SQLite file per user, no team workspace, no background daemon. Every agent on this machine reads the same file.
3. SQLite is the only implemented backend. PostgreSQL is the planned next adapter and is not available yet; libSQL, MySQL and MariaDB are out of scope. Do not offer any of them as available choices.
4. The location is `$ECHOES_HOME|$KIMI_CODE_HOME|~/.kimi-code/memory/memory.db`; `ECHOES_SQLITE_FILE` overrides the file and `ECHOES_HOME` overrides the home directory.
5. To check health from a terminal, run `echoes doctor --json`. Run `echoes backup` before moving or deleting the file.

Never print credentials or the contents of `.env` files.
