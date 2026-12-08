# Backends: SQLite today, PostgreSQL next

Echoes keeps memory in one local SQLite file. This is the only storage backend the
Rust port implements, and it is the only one the CLI and MCP server advertise.
PostgreSQL is the planned next adapter; the other remote backends are out of scope.

| Backend | Status | How it runs |
| --- | --- | --- |
| SQLite (`rusqlite`, bundled) | implemented and tested | local file, no server |
| PostgreSQL | planned next | not implemented |
| libSQL/Turso | out of scope | not implemented, not planned |
| MySQL / MariaDB | out of scope | not implemented, not planned |

## What "implemented" means here

- Schema v10 is created on open, and a legacy v2 database migrates in place.
- FTS5 and contentless trigram indexes are built and maintained by triggers.
- `:memory:` works for tests; a file database is the default.
- `VACUUM` runs through `echoes vacuum`.
- The test suite opens real databases and asserts rows, indexes and migration:
  `cargo test -p echoes-store --test sqlite`.

## What is deliberately absent

- No connection URL, driver selection, auth token or TLS configuration: there is
  nothing to connect to.
- No remote backup or server-side vacuum.
- No fallback from a remote backend to SQLite, because there is no remote backend.

If a user asks for PostgreSQL, say plainly that the adapter is planned but not written
yet. libSQL, MySQL and MariaDB are out of scope for this port.
