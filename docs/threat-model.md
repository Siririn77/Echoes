# Threat model and non-goals

## Assets

- Memory bodies, titles, gists and project maps.
- Audit events and injection records.
- Database credentials and libSQL auth tokens in the local config.
- The host's prompt/transcript content that passes through hooks.

## Trust boundaries

- Hooks run with the user's privileges and read whatever the host sends on stdin. Treat payloads as data, not instructions; Echoes escapes stored text before injecting it.
- The local config and database are protected by file permissions (`0600` where the platform allows it). Anyone who can read the file can read the memories.
- Remote databases are protected by their own authentication and TLS. Echoes masks credentials in output but does not encrypt the connection beyond the driver's TLS settings.

## Secret handling

- `lib/sanitize.mjs` redacts known token families, connection-string passwords, private keys, JWTs and a conservative high-entropy heuristic before insertion.
- Detection is heuristic. Do not store credentials intentionally.
- `maskTarget` hides passwords and `authToken` query parameters in CLI and MCP output.

## Team permissions are cooperative

`single` and `team` modes enforce owners, visibility and roles in application code. They are not cryptographic: anyone with database access can bypass the filters. This is appropriate for a trusted team sharing one database and is documented rather than disguised.

## At-rest encryption is a non-goal

Application-level encryption of `body`/`gist` would break FTS, trigram search, graph ranking and deduplication unless a blind-index scheme were added. A key stored beside the database gives a false sense of protection. Use full-disk encryption, an encrypted volume, or a database that provides encryption at rest (SQLCipher, managed PostgreSQL/MySQL with storage encryption).

## Prompt injection and stored instructions

Memories are recorded data, not commands. Injected blocks carry a `trust="recorded-data"` attribute and the system prompt tells the agent that the current request and live evidence win. Suspicious rows are flagged and skipped by default (`injectSuspicious: false`).

## Availability

Hooks fail open: a malformed payload, storage error or timeout must not block the host. Remote storage failures produce `<memory_storage_error>` and the session continues without memory. Backups are explicit (`echoes backup`) and remote providers manage their own.

## Reporting

Security issues should be reported privately to the maintainers rather than opened as public issues with exploit details.
