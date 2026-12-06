# Backends: measured, not promised

Every backend below was started for real, connected to, written to and searched. The command is the
same in each row: `test/remote/remote.test.mjs` through `npm run test:remote`, plus
`scripts/probe-backends.mjs` for a fast write/search smoke check.

Measured on 2026-12-07, Linux, 8 cores, Docker 29.10.

| Backend | Version | How it ran | Result | Time |
| --- | --- | --- | --- | --- |
| SQLite (`node:sqlite`) | Node 24.21.0 | local, no server | `npm test`: 385 tests, 379 pass, 6 skip, **0 fail** | 6.4 s |
| SQLite (`@libsql/client`) | Node 20.20.2 | `node:20` container | `npm test`: 385 tests, 379 pass, 6 skip, **0 fail** | 10.7 s |
| libSQL | `ghcr.io/tursodatabase/libsql-server:latest` | `-p 18080:8080`, `http://127.0.0.1:18080` | **pass** | 1.34 s |
| PostgreSQL | 16 | `postgres:16`, `-p 55432:5432` | **pass** | 266 ms |
| MySQL | 8 | `mysql:8`, `-p 53306:3306` | **pass** | 344 ms |
| MariaDB | 11.8.9 | `mariadb:11`, `-p 53307:3306` | **pass** | 230 ms |
| CockroachDB | 23.1.11 | `start-single-node --insecure`, `-p 26257:26257` | **pass** | 761 ms |
| YugabyteDB | latest | `bin/yugabyted start --daemon=false`, `-p 5433:5433` | **pass** | 822 ms |

The six skipped tests in `npm test` are the remote-backend cases: they only run when
`ECHOES_TEST_*_URL` is set, and they are the ones executed in the table above.

## What running them found

Three defects, none visible from the unit suite, all reproduced by the table above before being fixed.

1. **MySQL 8 refused every plain-TCP connection.** `mysql:8` defaults to `caching_sha2_password`, and
   `mysql2` will not fetch the server's RSA key unless asked, so the first connection failed with
   "Server requested authentication using caching_sha2_password". Fixed in `lib/db/mysql.mjs`:
   `allowPublicKeyRetrieval` is on for non-TLS connections and can be turned off explicitly.
2. **MariaDB 11.7+ rejected the schema.** `vector` became a reserved word when MariaDB added its native
   vector type, so `CREATE TABLE embeddings (... vector TEXT ...)` failed to parse, and the adapter
   reported a syntax error instead of a dialect problem. Fixed by quoting the column name on the mysql
   dialect (`lib/db/schema.mjs` → `vectorColumn`, used in the DDL and in `lib/embeddings.mjs`).
3. **CockroachDB returned counts as strings.** `pg` hands back `int8` as a string, so `successCount`
   arrived as `'1'`, and strict comparisons and JSON consumers saw a different type than on every other
   backend. Fixed in `lib/store.mjs` → `rowToMemory` coerces numeric columns at the row boundary.

Each fix has a test in `test/lib/backends.test.mjs`; each test was run against the previous commit and
failed there before passing here.

## Reproducing

```bash
docker run -d --name e-pg    -e POSTGRES_PASSWORD=kimimem -e POSTGRES_DB=echoes -p 55432:5432 postgres:16
docker run -d --name e-mysql -e MYSQL_ROOT_PASSWORD=kimimem -e MYSQL_DATABASE=echoes \
  -e MYSQL_USER=kimi -e MYSQL_PASSWORD=kimimem -p 53306:3306 mysql:8
docker run -d --name e-maria -e MARIADB_ROOT_PASSWORD=kimimem -e MARIADB_DATABASE=echoes \
  -e MARIADB_USER=kimi -e MARIADB_PASSWORD=kimimem -p 53307:3306 mariadb:11
docker run -d --name e-sqld  -p 18080:8080 ghcr.io/tursodatabase/libsql-server:latest
docker run -d --name e-crdb  -p 26257:26257 cockroachdb/cockroach:v23.1.11 start-single-node --insecure
docker run -d --name e-yb    -p 5433:5433 yugabytedb/yugabyte:latest bin/yugabyted start --daemon=false

# Build each URL locally from your own credentials, then export it.
# Passwords are not repeated here; .gitlab-ci.yml holds the CI ones in masked
# variables and the file is the source of truth for their local values.
export ECHOES_TEST_PG_URL="postgres://postgres:${PGPASS}@127.0.0.1:55432/echoes"
export ECHOES_TEST_MYSQL_URL="mysql://kimi:${MYPASS}@127.0.0.1:53306/echoes"
export ECHOES_TEST_MARIADB_URL="mariadb://kimi:${MYPASS}@127.0.0.1:53307/echoes"
export ECHOES_TEST_LIBSQL_URL="http://127.0.0.1:18080"
export ECHOES_TEST_COCKROACH_URL="postgres://root@127.0.0.1:26257/defaultdb?sslmode=disable"
export ECHOES_TEST_YUGABYTE_URL="postgres://yugabyte@127.0.0.1:5433/yugabyte?sslmode=disable"
npm run test:remote
```

`npm run test:remote` starts PostgreSQL, MySQL and MariaDB itself when no URL is given; libSQL,
CockroachDB and YugabyteDB must be provided through their `ECHOES_TEST_*_URL` variables.
