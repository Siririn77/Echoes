# Threat model and non-goals

## Assets

- Memory bodies, titles, gists and project maps.
- Audit events, injection records and captured episodes.
- The host's prompt and transcript content that passes through hooks.

## Trust boundaries

- Hooks run with the user's privileges and read whatever the host sends on stdin.
  Treat payloads as data, not instructions; Echoes escapes stored text before injecting it.
- The local database and config are protected by file permissions (`0600` where the
  platform allows it). Anyone who can read the file can read the memories.
- The local embedding model runs in-process. There is no embedding API and no key.

## Threats considered

- **Prompt injection through stored text.** Titles and bodies are escaped and wrapped
  in memory tags; suspicious rows are hidden from injection by default.
- **Secret leakage into memory.** Common token families and a conservative entropy
  check are redacted before storage.
- **A malicious transcript.** Transcripts are read as data; only message roles and
  text fields are used. Paths outside the given transcript are not opened.
- **Hook failure blocking the host.** Hooks fail open and exit 0.
- **Model download surprise.** Writes never download; only `echoes embed --download`
  touches the network.

## Non-goals

- Multi-user access control, roles and shared visibility: Echoes is single-user.
- Encryption at rest beyond the filesystem's own protection.
- Remote database authentication and TLS: remote adapters are not implemented.
- Hiding the memory file from the account that owns it.
