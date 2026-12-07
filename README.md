<p align="center">
  <img src="assets/banner.webp" alt="Echoes — two figures asleep on still dark water beneath a field of stars and a single four-pointed star" width="100%">
</p>

# Echoes

**Memory a coding agent can trust — because it says what it knows, and what it does not.**

[![ci](https://github.com/Siririn77/Echoes/actions/workflows/ci.yml/badge.svg)](https://github.com/Siririn77/Echoes/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.5-brightgreen.svg)](https://nodejs.org)
[![hosts](https://img.shields.io/badge/hosts-Kimi%20Code%20·%20Claude%20Code%20·%20Codex%20·%20Cursor%20·%20OpenCode%20·%20Hermes-6f42c1.svg)](#supported-hosts)

Every session starts from zero: the same project, the same conventions, the same
decisions explained again. Echoes is the part that remembers — one local store that
every agent on your machine reads and writes, so a rule learned in Claude Code is
known in Codex, and a decision made in a terminal is known in Hermes. Kimi Code is the host it was built for: install the plugin, reload, and the first session already has memory.

```bash
git clone https://github.com/Siririn77/Echoes.git && cd Echoes && npm install
node bin/echoes.mjs setup          # pick a database, pick a mode
echoes init --host claude --write  # or codex, cursor, opencode, gemini, hermes
```

## What it does

| | |
| --- | --- |
| **Remembers** | preferences, constraints, decisions, project maps, lessons, where the last session stopped |
| **Forgets on purpose** | facts that expired, rules a later fact replaced, anything the user asked to drop |
| **Refuses to guess** | a memory that failed loses confidence; a contradiction goes to review instead of silently winning |
| **Shows its work** | every stored item has an id, a source, a date and a history of edits |
| **Costs nothing idle** | one SQLite file, no daemon, no background model, no network calls unless you enable embeddings |

## See it in motion

<p align="center">
  <img src="assets/demo.gif" alt="Echoes demo: add two memories, restart the session, and the context returns" width="88%">
</p>

A real transcript: two memories added, a search that finds one, and the context block a new session receives. The lines are copied from an actual run in an empty home directory — `scripts/demo-story.json` is the transcript, `scripts/render-demo.py` only draws it.

## Why it is different

- **Facts, not transcripts.** The unit is an atomic fact with an owner, a date and a source — not a pasted conversation. On a measured corpus, sessions weighed 1.4 GB where the same rows as facts weigh 45 MB.
- **A graph only where someone asserted it.** A replaced fact writes a signed edge with its reason; machine guesses arrive as *proposals* and wait for a person to sign them. Machine-built edges measured 0.111 recall@5 against 0.920 without them — that is why the queue exists.
- **It learns from outcomes.** A memory that caused a failure loses confidence; a reusable workflow can be saved as a procedure.
- **One memory, many hosts.** Kimi Code, Claude Code, Codex, Gemini CLI, Cursor, OpenCode and Hermes share one store.
- **Local-first and inspectable.** SQLite is the default. No daemon, no hidden model, no vendor lock-in.

## One command for the whole cycle

```bash
echoes cycle          # distill raw episodes -> facts, queue graph proposals, run maintenance
echoes cycle --llm    # same, with the model distilling each episode
echoes update         # is a newer commit out there?
```

`--dry-run` counts everything and writes nothing. Distillation by rules costs nothing and finds about 1.5% of episodes; with a model it found 2.4 facts per episode. That difference is the cost of cheap extraction, stated rather than hidden.

## How it works (the 60-second version)

Think of Echoes as **a notebook with a librarian**.

- **Hooks are automatic checkpoints.** The host calls Echoes when a session starts, when you send a prompt, and when the agent stops.
- **The memory tool is the notebook API.** The agent can add, search, update, link and delete entries through one `memory(action=...)` tool.
- **The database is the notebook.** By default it is one SQLite file on your machine; you can point it at libSQL/Turso, PostgreSQL, MySQL or MariaDB.

```mermaid
flowchart LR
  A[Agent session] -->|1. SessionStart| B[Echoes hook]
  B -->|2. reads| C[(Memory database)]
  C -->|3. injects compact context| A
  A -->|4. saves or updates via memory tool| C
  A -->|5. Stop| D[Echoes hook]
  D -->|6. records success or failure| C
```

In a session:

1. **Start:** the hook reads the notebook and injects a small, relevant context block.
2. **Work:** the agent calls `memory(action="search")` when it needs more, and `add`/`update` when it learns something durable.
3. **Stop:** the hook looks for failure signals and asks the agent to record an outcome or a lesson.
4. **Next session:** the loop repeats, but the notebook is smarter.

There is no magic and no background model. Hooks are small Node scripts; the MCP tool is the same process the host already launches; the database is a normal SQLite file or server.

## Install

### Requirements

Node 22.5 or newer. The default SQLite driver is the built-in `node:sqlite`, which ships from
22.5 and needs no native build. libSQL, PostgreSQL, MySQL and MariaDB are optional drivers
and only load when you point the config at them.

If you can run `node` and edit a JSON file, you can install it. There is no npm package yet,
so the source is the distribution: the block at the top of this page is the whole install.

### Kimi Code

```text
/plugins install /path/to/echoes
/reload
```

Start a new session. The first-run wizard asks which database and workspace mode to use:

```bash
node bin/echoes.mjs setup
```

### Other hosts

```bash
echoes hosts
echoes init --host claude --write
echoes init --host codex --write
echoes init --host gemini --write
echoes init --host cursor --write
echoes init --host opencode --write
```

`echoes init` prints the config by default; `--write` merges it and preserves unrelated keys. `--uninstall` removes only Echoes entries.

### Any MCP agent

```json
{
  "mcpServers": {
    "echoes": {
      "command": "node",
      "args": ["/path/to/echoes/server/mcp.mjs"],
      "env": { "ECHOES_HOME": "/home/you/.echoes" }
    }
  }
}
```

Without host hooks there is no automatic session-start injection; call `memory(action="search")` when context matters.

## Supported hosts

| Host | What `echoes init` sets up | Notes |
| --- | --- | --- |
| **Kimi Code** | native plugin hooks and MCP | Install with `/plugins install` — works out of the box, no JSON editing |
| **Claude Code** | `.claude/settings.json`, `.mcp.json` | Context via `hookSpecificOutput`; 10k character cap |
| **Codex** | `.codex/hooks.json` | Trust hooks with `/hooks`; MCP TOML is printed |
| **Gemini CLI** | `.gemini/settings.json` | Hooks and `mcpServers` in one file |
| **Cursor** | `.cursor/hooks.json`, `.cursor/mcp.json` | No prompt-time context channel |
| **OpenCode V2** | `.opencode/plugins/echoes.js`, `opencode.json` | Stop nudges use the experimental idle hook |
| **Hermes** | Python memory provider (`integrations/hermes/`) | Same slot as OpenViking; one store per profile |

Per-host details and a manual checklist: [docs/hosts.md](docs/hosts.md).

## Storage

| Backend | Package | Notes |
| --- | --- | --- |
| SQLite | built in / `@libsql/client` | Default. Local file, FTS5 + trigram, `VACUUM INTO` backups. |
| libSQL/Turso | `@libsql/client` | Remote SQLite or a local `file:` URL. |
| PostgreSQL | `pg` | Pooled connections; also CockroachDB and YugabyteDB. |
| MySQL | `mysql2` | `utf8mb4`, generated column for the active-slot index. |
| MariaDB | `mysql2` | Same adapter as MySQL, recorded as a separate dialect. |

The selected backend is the single source of truth. To move, run `echoes setup --migrate`; JSONL export/import is the portable path.

By default the config and database live in `~/.kimi-code/memory`. Set `ECHOES_HOME` to keep them somewhere else.

## Two switches

- **Aggressiveness:** `memory` makes Echoes an optional aid; `sovereign` (default) makes it the canonical memory that the agent should consult and maintain.
- **Workspace:** `single` (default) is private memory for one person; `team` adds owners, visibility and roles for shared project memory.

Both are chosen during `echoes setup` and can be changed later with `echoes mode` and `echoes workspace`.

## What it remembers

- **Preferences and rules** — package manager, style, review checklist, hard constraints.
- **Decisions and constraints** — why an approach was chosen or rejected.
- **Project maps** — where the code lives, how it flows, how to run and test it.
- **Lessons and procedures** — reusable workflows with success/failure counts.
- **Profile and handoff** — who you are, how the agent should work, where the last session stopped.
- **Contradictions** — explicit review before an old rule is superseded.
- **Near-duplicates** — merged on write by default; protected rules, pinned memories and facts with different numbers are never merged.

Long bodies are injected as one-sentence gists; the full text stays one `memory(action="expand")` call away.

## Benchmarks

A deterministic synthetic corpus: 84 memories, 72 queries across exact, paraphrase, Russian, Chinese, duplicate and stale-rule cases.

| Mode | recall@1 | recall@5 | MRR | duplicate rate | stale rate |
| --- | --- | --- | --- | --- | --- |
| no memory | 0 | 0 | 0 | — | — |
| lexical | 0.917 | 1.0 | 1.0 | 0.667 | 0 |
| hybrid (local embedder) | 0.917 | 1.0 | 1.0 | 0.403 | 0 |

The stale-rule rate is published on purpose: the corpus links each old rule to its replacement, and Echoes returns the old rule in none of the stale cases; systems that only receive both texts return it in all of them. Explicit conflict review is the way to record a replacement.

Against other memory layers, same corpus and same embedder: Echoes recall@1 0.917 with MRR 1.000, above mem0 OSS with its default search (0.861) and OpenViking (0.847). mem0's default LLM mode removes every duplicate but drops recall@1 to 0.528, grows answers to 916 characters and costs 84 LLM calls and ~705k tokens for 84 writes. On 84 memories the three systems are level on recall@5 (1.000); the order differs on duplicate-pair and stale-rule queries. The full head-to-head — mem0, Letta, Zep/Graphiti and OpenViking, with the feature matrix and the honest caveats — is in [docs/comparison.md](docs/comparison.md).

With write-time consolidation enabled, the same corpus collapses from 84 to 72 memories, so no result can hold both twins. Group recall@5 on that run is 1.000 (`npm run bench:dedupe`). Scale behavior at 1k/10k/100k and the `scanLimit` cliff: [docs/scale.md](docs/scale.md).

A second corpus is built to be hard: 1000 memories, 200 queries, near-duplicate traps, negation, stale rules, scope, 2000-character bodies, code identifiers, cross-lingual paraphrases and 260 hard negatives that share the vocabulary of an answer without containing it. Same local embedder, three seeds, mem0 and OpenViking seeded verbatim. There Echoes finds every expected memory in the top five (recall@5 1.000 across all 600 query runs) and puts it first more often than any measured system (recall@1 0.938, MRR 1.000, against 0.787 for OpenViking and mem0 vector-only). It keeps both halves of every multi-hop answer in the top five, digs the one sentence out of a 2000-character body, puts the definition of a constant above notes that mention it, and never returns a rule that a later memory superseded. Echoes answers in 73 ms median (faster than mem0's 87–102 ms, slower than OpenViking's 25 ms), and every category is published: [docs/hard-comparison.md](docs/hard-comparison.md).

```bash
npm run bench
npm run bench:write
```

Method and caveats: [docs/benchmarks.md](docs/benchmarks.md).

## Semantic search (optional)

Disabled by default. Point it at an Ollama or OpenAI-compatible embedding endpoint:

```json
{
  "embeddings": {
    "enabled": true,
    "provider": "ollama",
    "url": "http://127.0.0.1:11434",
    "model": "nomic-embed-text",
    "minSimilarity": 0.35
  }
}
```

```bash
echoes embed --limit 500
echoes efficiency
```

Lexical search remains the primary path; embeddings add a bounded vector rerank and cover paraphrases. Provider errors fall back silently.

## Commands

```bash
echoes setup                      # database and workspace wizard
echoes hosts                      # what is installed for each host
echoes init --host claude --write # generate host config
echoes add "..." --title "..."    # save a memory
echoes search "..."               # find memories
echoes stats                      # counts and health
echoes doctor                     # connection, schema, profile, map, hosts
echoes embed                      # backfill embeddings
echoes consolidate                # find near-duplicates (--apply, --mode llm)
echoes consolidate --stale        # review old-versus-new rules (--apply to supersede)
echoes help                       # everything, including whimsy aliases
```

Whimsy aliases: `embrace` (map), `letgo` (delete), `whoami` (profile), `baton` (handoff), `pulse` (doctor), `remember` (add), `whisper` (search), `story` (stats), `confess` (conflicts).

## Storage, measured

The same 16 543 rows, two ways, on SQLite:

| | Stored as sessions | Stored as facts |
| --- | --- | --- |
| text | 179.6 MB | 8.4 MB |
| word index (FTS5) | 142.2 MB | 2.0 MB |
| trigram index | 2.7 MB | 9.4 MB |
| journal (`events`) | 16.3 MB | 19.0 MB |
| **database file** | **347 MB** | **45 MB** |

Sessions are capped at `limits.maxBodyChars` (20 000 by default); the journal stores a body hash instead of a copy; the trigram index only holds bodies up to 600 characters, because it grows with text length, not with row count.

## Status

`0.x`. The database schema and the CLI are stable enough to run daily; the plugin API is not frozen. Every benchmark number in this repository comes from corpora we built ourselves — they measure retrieval behaviour, not task success, and they are reported with the caveat attached rather than as a leaderboard score.

## Limits

- The benchmark is synthetic; it measures retrieval behavior, not real-world task success.
- Semantic retrieval depends on the embedding model and scans a bounded candidate set in JS; it is not a vector database.
- Team permissions are cooperative, not cryptographic. There is no application-level encryption at rest; use disk or database encryption.
- **Windows is not tested.** The suite has POSIX assumptions around paths and permissions, and the Windows job is removed until someone can debug it on a real machine rather than guess at a log behind an admin wall.
- Claude truncates hook context at 10,000 characters. Cursor has no prompt-time context channel. OpenCode stop nudges use an experimental hook.
- A project map and a session handoff are working state, not eternal truth; both carry a `stale` flag.

See [docs/threat-model.md](docs/threat-model.md) for the security model and [docs/distribution.md](docs/distribution.md) for publishing.

## Docs

- [Host adapters](docs/hosts.md)
- [Benchmarks](docs/benchmarks.md)
- [Scale](docs/scale.md)
- [Hard retrieval benchmark](docs/hard-comparison.md)
- [Comparison with mem0, Letta, Zep and OpenViking](docs/comparison.md)
- [Security and threat model](docs/threat-model.md)
- [Distribution checklist](docs/distribution.md)
- [Launch copy](docs/launch.md)
- [Changelog](CHANGELOG.md)

## Brand

<p align="center">
  <img src="assets/logo-round.png" alt="Echoes logo: a pearl of memory cradled above still water" width="128">
</p>

The mark is a pearl of memory held above still water — an echo that stays after the voice is gone.

## License

MIT. Use it, fork it, embed it, sell it, change it — just keep the copyright notice. Echoes is a contribution to everyone.
