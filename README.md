<p align="center">
  <img src="assets/banner.webp" alt="Echoes — two young people lying on still water under an aurora, holding hands" width="100%">
</p>

# Echoes

**Persistent memory for coding agents.** Stop re-teaching your agent the same project every session.

**MIT** · **Node 20.11+** · **SQLite / libSQL / PostgreSQL / MySQL / MariaDB**

Echoes remembers durable preferences, decisions, constraints, project maps and lessons, then injects the right context at session start. It also records outcomes, so rules that fail stop being trusted.

## See it in motion

<p align="center">
  <img src="assets/demo.gif" alt="Echoes demo: add two memories, restart the session, and the context returns" width="88%">
</p>

A real CLI capture: add two memories, start a fresh session, and the same context comes back. No mock-up.

## Why it is different

- **It learns from outcomes.** A memory that caused a failure loses confidence; a reusable workflow can be saved as a procedure.
- **One memory, many hosts.** Kimi Code, Claude Code, Codex, Gemini CLI, Cursor and OpenCode V2 share the same store.
- **Local-first and inspectable.** SQLite is the default. No daemon, no hidden model, no vendor lock-in.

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

Node 20.11 or newer. On Node 22.5+ the default SQLite backend uses the built-in `node:sqlite`; Node 20 opens the same file through `@libsql/client`, so `npm install` is required there.

If you can run `node` and edit a JSON file, you can install it.

```bash
git clone https://gitrepos.olivegridinc.com/navia/echoes.git
cd echoes
npm install
```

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
| **Kimi Code** | native plugin hooks and MCP | Install with `/plugins install` |
| **Claude Code** | `.claude/settings.json`, `.mcp.json` | Context via `hookSpecificOutput`; 10k character cap |
| **Codex** | `.codex/hooks.json` | Trust hooks with `/hooks`; MCP TOML is printed |
| **Gemini CLI** | `.gemini/settings.json` | Hooks and `mcpServers` in one file |
| **Cursor** | `.cursor/hooks.json`, `.cursor/mcp.json` | No prompt-time context channel |
| **OpenCode V2** | `.opencode/plugins/echoes.js`, `opencode.json` | Stop nudges use the experimental idle hook |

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

Long bodies are injected as one-sentence gists; the full text stays one `memory(action="expand")` call away.

## Benchmarks

A deterministic synthetic corpus: 84 memories, 72 queries across exact, paraphrase, Russian, Chinese, duplicate and stale-rule cases.

| Mode | recall@1 | recall@5 | MRR | duplicate rate | stale rate |
| --- | --- | --- | --- | --- | --- |
| no memory | 0 | 0 | 0 | — | — |
| lexical | 0.75 | 1.0 | 0.917 | 0.667 | 1.0 |
| hybrid (local embedder) | 0.889 | 1.0 | 0.984 | 0.167 | 1.0 |

The stale-rule rate is published on purpose: retrieval surfaces the old rule in every stale case. Optional embeddings and explicit conflict review are the response.

Against other memory layers, same corpus and same embedder: Echoes recall@1 0.889 and duplicate rate 0.167, mem0 OSS vector-only 0.861 and 0.639. mem0's default LLM mode removes every duplicate but drops recall@1 to 0.528, grows answers to 916 characters and costs 84 LLM calls and ~705k tokens for 84 writes. The full head-to-head — mem0, Letta, Zep/Graphiti and OpenViking, with the feature matrix and the honest caveats — is in [docs/comparison.md](docs/comparison.md).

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
echoes help                       # everything, including whimsy aliases
```

Whimsy aliases: `embrace` (map), `letgo` (delete), `whoami` (profile), `baton` (handoff), `pulse` (doctor), `remember` (add), `whisper` (search), `story` (stats), `confess` (conflicts).

## Limits

- The benchmark is synthetic; it measures retrieval behavior, not real-world task success.
- Semantic retrieval depends on the embedding model and scans a bounded candidate set in JS; it is not a vector database.
- Team permissions are cooperative, not cryptographic. There is no application-level encryption at rest; use disk or database encryption.
- Claude truncates hook context at 10,000 characters. Cursor has no prompt-time context channel. OpenCode stop nudges use an experimental hook.
- A project map and a session handoff are working state, not eternal truth; both carry a `stale` flag.

See [docs/threat-model.md](docs/threat-model.md) for the security model and [docs/distribution.md](docs/distribution.md) for publishing.

## Docs

- [Host adapters](docs/hosts.md)
- [Benchmarks](docs/benchmarks.md)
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
