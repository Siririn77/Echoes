# Security

## What Echoes stores

Everything you give the agent and everything the agent decides to remember: text,
project ids, timestamps, and a journal of changes. By default that is one SQLite file
under `~/.kimi-code/memory` (or `$ECHOES_HOME`), readable only by your user.

There is **no application-level encryption**. Use disk encryption, or a database that
encrypts at rest. Team permissions are cooperative, not cryptographic: they stop mistakes,
not an attacker with the file.

## Secrets

`redactSecrets` removes common key shapes (API keys, tokens, private-key blocks) before a
memory is written. That is a safety net, not a guarantee — do not paste secrets into a
session you would not want on disk.

## Reporting a vulnerability

Open a private report through GitHub Security Advisories on this repository, or email the
maintainer listed in `package.json`. Please do not open a public issue for a vulnerability.
Include the version, a minimal reproduction and the impact you believe it has.
