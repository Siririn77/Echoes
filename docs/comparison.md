# Echoes vs other agent memory systems

A head-to-head look at what each memory layer actually does, how it is deployed, and how Echoes and mem0 behave on the same retrieval corpus with the same embedding model.

Measured on 2026-12-06 on one workstation (2× RTX 3090, Node 22, Linux). Everything in the retrieval table was executed locally; everything in the feature matrix comes from each project's repository and docs.

## Short version

- On the same 84-memory / 72-query corpus with the same embedder, **Echoes returns the right memory first more often** (recall@1 0.889 vs 0.861) and **surfaces near-duplicates far less often** (0.167 vs 0.639 of queries).
- Both systems keep the stale rule reachable in 100% of stale cases; Echoes ranks the current rule first in 5 of 6, mem0 in 4 of 6.
- Echoes answers in **37 ms** per query on GPU (453 ms on CPU), mem0 in **82 ms** (328 ms on CPU). Echoes also returns shorter answers: 209 vs 277 characters per query.
- mem0 is the closest architectural competitor: a memory layer for agents with vector stores and LLM-driven consolidation. Letta is an agent runtime, Zep/Graphiti is a temporal knowledge-graph service, OpenViking is a context database with memory, resources and skills.
- Echoes is built for exactly one shape: **hooks inside existing coding agents**, with **no service, no LLM and no graph database** required, under **MIT**.

## What was measured

Corpus (`bench/scenarios.mjs`): 12 topics × 7 memories = 84 memories, 6 queries per topic = 72 queries.

| Category | What it probes |
| --- | --- |
| `exact` | query shares terms with the target memory |
| `paraphrase` | query uses different words ("ship" vs "Kubernetes rollout") |
| `russian` | inflected Russian query against Russian memory text |
| `chinese` | Chinese query against Chinese memory text |
| `duplicate` | two near-identical memories in the corpus |
| `stale` | an old rule competes with the current one |

Metrics: recall@1, recall@5, MRR, precision@5, duplicate rate (share of queries whose top 5 contains both memories of a duplicate pair), stale rate (share of stale queries that retrieve the old rule).

### Setup

| | Echoes | mem0 OSS |
| --- | --- | --- |
| Version | 0.20.0 | `mem0ai` 3.3.1 |
| Store | SQLite (`:memory:`) | in-process vector store |
| Retrieval | hybrid lexical + vector rerank | vector-only |
| Embedder | `fast-multilingual-e5-large` (FP32 ONNX, 1024 dim) | same model, same server |
| Top-k | 5 | 5, `threshold: 0` |
| Write path | deterministic `addMemory` | `infer: false` (no LLM extraction) |

Both systems talked to the same local embedding server, so model quality is held constant. The embedder ran on two RTX 3090s: one `onnxruntime-gpu` worker per card behind a round-robin proxy. GPU vectors matched the CPU `fastembed` reference at cosine 1.000000.

The harness lives in [`bench/competitors/`](../bench/competitors/) and writes `bench/results/echoes-semantic.json` and `bench/results/mem0.json`.

> `infer: false` is the fair retrieval-only comparison: Echoes has no LLM and cannot extract or merge facts at write time. mem0's default mode uses an LLM to decide ADD/UPDATE/DELETE, which would change both duplicates and staleness — and adds an LLM call per write. That mode was not measured.

## Retrieval results

Same corpus, same embedder, same machine:

| System | recall@1 | recall@5 | MRR | precision@5 | duplicate rate | stale rate | latency mean / p95 | chars per query |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| no memory | 0 | 0 | 0 | 0 | — | — | 0 | 0 |
| Echoes, lexical only | 0.750 | 1.000 | 0.917 | 0.233 | 0.667 | 1.000 | — | — |
| Echoes, hybrid, CPU | 0.889 | 1.000 | 0.984 | 0.233 | 0.167 | 1.000 | 452.9 / 460.1 ms | 208.3 |
| Echoes, hybrid, 2× GPU | 0.889 | 1.000 | 0.984 | 0.233 | 0.167 | 1.000 | 37.3 / 76.5 ms | 208.7 |
| mem0 OSS, 2× GPU | 0.861 | 1.000 | 0.972 | 0.233 | 0.639 | 1.000 | 82.1 / 257.8 ms | 276.6 |

Latency is the full retrieval call including the embedding HTTP request, measured sequentially, one query at a time. It is not a throughput benchmark: the second GPU mostly helps when requests overlap, which this harness does not do.

### By category

| Category | Echoes recall@1 | mem0 recall@1 | Echoes MRR | mem0 MRR | Echoes dup rate | mem0 dup rate |
| --- | --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 1.000 | 1.000 | 0 | 0.833 |
| paraphrase | 1.000 | 1.000 | 1.000 | 1.000 | 0 | 1.000 |
| russian | 1.000 | 1.000 | 1.000 | 1.000 | 0 | 0 |
| chinese | 1.000 | 1.000 | 1.000 | 1.000 | 0 | 0 |
| duplicate | 0.500 | 0.500 | 1.000 | 1.000 | 1.000 | 1.000 |
| stale | 0.833 | 0.667 | 0.903 | 0.833 | 0 | 1.000 |

### What the numbers say

- **Paraphrase and multilingual queries are solved by the embedder, not by the memory layer.** With a strong multilingual model both systems hit 1.0 in every language category. A memory layer that cannot use embeddings is the one that struggles here.
- **The differences are in ranking hygiene, not raw similarity.** Echoes collapses near-duplicate memories and demotes stale ones before returning top-k; mem0 vector-only returns both twins, which is why its duplicate rate is 3.8× higher on the same corpus.
- **mem0's precision is not the problem; its result set is just noisier and larger.** Both return one expected memory in the top 5 (precision@5 0.233 = 1/5 minus duplicate padding); mem0 spends 68 more characters per query to do it.
- **Neither system solves staleness alone.** Both retrieve the old rule in every stale query; explicit conflict review or temporal invalidation is required to fix that. Echoes has a review command and a `stale` flag; Zep/Graphiti models invalidation as graph edges.
- **The CPU row matters for adoption.** Without a GPU, the same quality costs ~450 ms per query; with one, ~37 ms. Echoes degrades gracefully: lexical search still works with embeddings disabled.

## Feature matrix

Checked against each project's repository and docs on 2026-12-06. Star counts are from the same date. Cells marked **?** were not verifiable from docs and are not claims.

| | Echoes | mem0 | Letta | Zep + Graphiti | OpenViking |
| --- | --- | --- | --- | --- | --- |
| License | MIT | Apache-2.0 | Apache-2.0 | Apache-2.0 | AGPL-3.0 |
| Stars | new | ~70k | ~26k | ~5k / ~33k | ~43k |
| Form factor | hooks + MCP server | SDK / library + cloud | agent server + SDK | service + SDK | context DB + host adapters |
| Runs with no service | yes — SQLite/libSQL/PG/MySQL | yes, with a local vector store | no — needs its server | no — needs a graph DB | local mode available |
| Storage | SQLite, libSQL/Turso, PostgreSQL, MySQL, MariaDB | vector store (Qdrant, pgvector, …), optional graph | Postgres + vector DB | Neo4j / FalkorDB | own context store |
| Retrieval | FTS + trigram, optional vector rerank, importance/recency | vector similarity | memory blocks + archival search | graph + vector + time | progressive L0/L1/L2 |
| Dedup / staleness | duplicate collapse + explicit conflict review | LLM ADD/UPDATE/DELETE in default mode | agent-managed | temporal invalidation | ? |
| Learns from task outcomes | yes — deterministic stop-hook feedback | via LLM extraction | via agent self-editing | not as a first-class feature | self-evolving context |
| Repository / project map | yes, auto-updated on change | no | no | no | resources and skills, not a repo map |
| Session handoff | yes | no | conversation state | no | ? |
| Contradiction handling | explicit review surface | LLM decides | agent decides | automatic, edge-based | ? |
| Host integration | Kimi Code, Claude Code, Codex, Cursor, OpenCode, Gemini CLI via hooks | SDK/API, framework integrations | own runtime, MCP | SDK/API | Kimi Code, Claude Code, Codex, Cursor, OpenCode |
| Team / multi-user | single-user and cooperative team mode | multi-user via `user_id` | multi-agent | multi-tenant | ? |
| LLM required to write | no | yes in default mode | yes — the agent is the LLM | yes for extraction | ? |
| Measured on this corpus | yes | yes | not run | not run | not run |

## How each one is built, and who it is for

### Echoes (this repo)

Hooks into six coding agents, stores memory in the database you already run, and injects a compact context block at session start. No daemon, no graph database, no per-write LLM call. Learning is deterministic: the stop hook reads the transcript tail for failure evidence (non-zero exits, failing tests, repeated questions) and asks the agent to record the outcome. Project maps, handoffs, profile, contradictions and team mode are first-class.

Trade-off: retrieval is SQL + trigram + an optional bounded vector rerank, not a dedicated vector database. On very large corpora with heavy paraphrase traffic, a real ANN index will win on latency.

### mem0

The most popular memory layer, and the right comparison point. It extracts facts with an LLM, stores them in a pluggable vector store, and optionally in a graph. Its managed platform and breadth of integrations are real advantages. The trade-off is the write path: every remembered message normally costs an LLM call, and quality depends on that extraction prompt. The retrieval-only run above shows what the vector layer does without it.

### Letta

A platform for stateful agents rather than a memory plugin. Memory blocks (always in context), recall memory (conversation history) and archival memory (semantic search) are edited by the agent itself. It is the closest thing to "an agent that remembers everything", but you adopt Letta's runtime, not your existing CLI.

### Zep + Graphiti

Temporal knowledge graphs as a service. Facts are nodes with validity intervals, so "what was true in March" is a query, not a guess. This is the strongest answer to staleness in the group. The cost is infrastructure: a graph database, an extraction pipeline and an LLM in the loop.

### OpenViking

A self-evolving context database that bundles memory, resources and skills behind progressive retrieval levels. It positions itself as the context substrate for coding agents and already lists the same hosts Echoes targets. Two practical differences: AGPL-3.0 rather than MIT, and a context-store service rather than hooks over your existing database. It is the closest competitor by positioning, and it was not run here because it needs its own service stack.

### Adjacent, not compared

`langchain-ai/openwiki` (~18k, MIT) generates documentation wikis. Useful next to a memory layer, but it answers "what does this codebase do", not "what did we decide and why".

## Limitations

- **Synthetic corpus.** 84 memories is small. It measures ranking behavior, not task success in a real repository.
- **Retrieval only.** No LLM extraction, no consolidation, no agent loop. mem0's default mode would change duplicate and stale numbers in both directions.
- **Same embedder, no E5 prefixes.** Both systems embedded raw text without `query:`/`passage:` prefixes, so absolute recall is below what a tuned E5 setup would give. The comparison stays fair because both sides are treated identically.
- **Sequential latency.** One query at a time; the dual-GPU setup is not a throughput claim.
- **Only two systems were executed.** Letta, Zep/Graphiti and OpenViking need their own services and models. Their rows are documentation, not measurements.
- **Feature matrix ages.** Memory tooling moves fast; treat cells as a snapshot, not a spec.

## Reproduce

```bash
cd bench/competitors
npm install

# CPU: local fastembed server
FASTEMBED_CACHE=/tmp/echoes-fastembed node local-embed-server.mjs

# GPU (Linux + NVIDIA): one worker per card, then the proxy
# see bench/competitors/README.md for CUDA library setup
BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 node run-echoes.mjs
BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 node run-mem0.mjs
```
