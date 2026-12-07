# Security

## What Echoes stores

Everything you give the agent and everything the agent decides to remember: text,
project ids, timestamps, embeddings and a journal of changes. By default that is one
SQLite file under `~/.kimi-code/memory` (or `$ECHOES_HOME`), readable only by your user.

There is **no application-level encryption**. Use disk encryption if the machine is
shared. Echoes is single-user: there are no team permissions, roles or shared tenants.

## Secrets

`redact_secrets` removes common key shapes (API keys, tokens, private-key blocks) before
a memory is written. That is a safety net, not a guarantee — do not paste secrets into a
session you would not want on disk.

The local embedding model runs in-process and needs no API key. The only network call is
the one-time model download started explicitly with `echoes embed --download`.

## Reporting a vulnerability

Open a private report through GitHub Security Advisories on this repository. Please do
not open a public issue for a vulnerability. Include the version, a minimal reproduction
and the impact you believe it has.
