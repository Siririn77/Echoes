# Launch copy

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


Ready-to-post text for the 0.20.0 launch. Numbers come from `bench/results/latest.json`; the benchmark is synthetic and labeled as such. Do not add claims that are not in this document.

## One-liner

**Echoes is a persistent, outcome-learning memory layer for coding agents.** It remembers decisions, preferences and mistakes, injects them at session start, and learns from what actually worked.

## Three points

- **One memory, six hosts.** Kimi Code, Claude Code, Codex, Gemini CLI, Cursor and OpenCode V2 share the same store through native lifecycle hooks.
- **Local-first, no daemon.** SQLite is the default; libSQL/Turso, PostgreSQL, MySQL and MariaDB are optional. Node 20.11+, MIT.
- **Measured.** A deterministic 84-memory / 72-query benchmark ships with the repo: recall@1 0.75, recall@5 1.0, MRR 0.917. The stale-rule rate of 1.0 is published too — it is why semantic retrieval is now an opt-in layer.

## Hacker News

**Title:** Show HN: Echoes – persistent memory for coding agents, with a benchmark

**Body:**

Every coding session starts by re-learning the same things: how the project deploys, which package manager the team uses, why the obvious fix was rejected last month. Chat summaries help for one conversation and then disappear.

Echoes is a memory layer for coding agents. It stores durable preferences, decisions, constraints, project maps and lessons; injects the relevant ones at session start; and records outcomes so rules that fail stop being trusted. It is local-first SQLite, with optional libSQL/PostgreSQL/MySQL, and it adapts to Kimi Code, Claude Code, Codex, Gemini CLI, Cursor and OpenCode V2 through their native hooks.

The part I care most about is the benchmark. It is small and synthetic — 84 memories, 72 queries across exact, paraphrase, Russian, Chinese, duplicate and stale-rule cases — but it is reproducible and shipped with the repo. Lexical retrieval gets recall@1 0.75, recall@5 1.0, MRR 0.917. It also retrieves the old rule in every stale case; that number is in the README instead of being hidden. Optional embeddings and explicit supersede/conflict review are the response.

MIT, no hosted service, no telemetry. Source and demo GIF: https://github.com/Siririn77/echoes

I would value feedback on two things: what would make you trust a memory layer with your project rules, and which host or database you would want tested next.

## Reddit — r/LocalLLaMA

**Title:** Echoes: local-first persistent memory for coding agents, with a reproducible retrieval benchmark

**Body:**

I built Echoes because agent memory usually means either a giant chat summary or a hosted service. I wanted something that lives next to the repo, survives restarts, and can explain why it believes a rule is still valid.

What it does:

- stores preferences, decisions, constraints, project maps and session handoffs;
- injects a compact context at session start and prompt-relevant memories on each turn;
- records success/failure outcomes and turns repeated corrections into lessons;
- supports SQLite (default), libSQL/Turso, PostgreSQL, MySQL and MariaDB;
- speaks the hook protocols of Kimi Code, Claude Code, Codex, Gemini CLI, Cursor and OpenCode V2.

The benchmark is deliberately boring and reproducible: 84 synthetic memories, 72 queries, lexical baseline recall@1 0.75, recall@5 1.0, MRR 0.917. It also shows the weak spot — stale rules are retrieved in every stale case — so semantic retrieval is opt-in and conflict review is explicit.

Known limits: synthetic benchmark, cooperative (not cryptographic) team permissions, no app-level encryption at rest, and Cursor cannot inject prompt-time context. MIT.

Repo + demo: https://github.com/Siririn77/echoes

Happy to answer questions about the hook adapters, the schema, or the benchmark harness.

## X / Twitter thread

1/ Coding agents forget everything between sessions. I built **Echoes** — a persistent, outcome-learning memory layer for coding agents. Local-first SQLite, MIT, no daemon. https://github.com/Siririn77/echoes

2/ It is not a chat summary. Echoes stores preferences, decisions, constraints, project maps and lessons, then injects a compact context at session start. It also records success/failure so bad rules lose trust.

3/ One memory, six hosts: Kimi Code, Claude Code, Codex, Gemini CLI, Cursor and OpenCode V2. Each host gets its native hook envelope; the store and the MCP tools are the same.

4/ Measured, not vibes: 84 memories, 72 queries, lexical recall@1 0.75, recall@5 1.0, MRR 0.917. The stale-rule rate is 1.0 and it is published — that weakness is why embeddings are opt-in.

5/ Install from source, run the wizard, keep the memory:
`git clone … && cd echoes && npm install`
`node bin/echoes.mjs setup`
Demo GIF and benchmark methodology are in the README. Feedback welcome — especially from people running Claude Code or Codex daily.

## GitLab release notes

Echoes 0.20.0 adds a reproducible retrieval benchmark, host operations (`hosts --scope`, `init --uninstall`, doctor checks, per-host context caps), optional semantic retrieval with schema v7, cross-platform packaging and CI, and the launch visuals.

Benchmark: 84 memories, 72 queries, lexical recall@1 0.75, recall@5 1.0, MRR 0.917, stale-rule rate 1.0.

Known limits: synthetic benchmark; semantic retrieval is opt-in and provider-dependent; team permissions are cooperative; no app-level encryption at rest; npm publication requires external credentials.

## Publishing order

1. npm publish (after authentication).
2. GitLab release from tag `v0.20.0`.
3. Post the demo GIF and benchmark table.
4. Hacker News, then Reddit, then X — do not post all at once.
5. Set `assets/social-preview.png` as the repository social preview.
