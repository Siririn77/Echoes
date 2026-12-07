# Backends: SQLite today, remote adapters not implemented

Echoes keeps memory in one local SQLite file. This is the only storage backend the
Rust port implements, and it is the only one the CLI and MCP server advertise.

| Backend | Status | How it runs |
| --- | --- | --- |
| SQLite (`rusqlite`, bundled) | implemented and tested | local file, no server |
| libSQL/Turso | planned | not implemented |
| PostgreSQL | planned | not implemented |
| MySQL / MariaDB | planned | not implemented |

## What "implemented" means here

- Schema v8 is created on open, and a legacy v2 database migrates in place.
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

If a user asks for libSQL, PostgreSQL or MySQL, say plainly that the adapter is not
written yet. Do not point at the old Node measurements in
`docs/benchmarks.md` or `docs/lme-experiments.md` as evidence for the Rust port.
