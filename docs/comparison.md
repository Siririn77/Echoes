# Echoes vs other agent memory systems

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


A head-to-head look at what each memory layer actually does, how it is deployed, and how Echoes and mem0 behave on the same retrieval corpus with the same embedding model.

Measured on one workstation (2× RTX 3090, Node 22, Linux). The Echoes rows were re-measured on 2026-12-07 with Echoes 0.23.0; the mem0 and OpenViking rows come from 2026-12-06, with the same corpus and the same embedder. Everything in the retrieval tables was executed locally; everything in the feature matrix comes from each project's repository and docs.

## Short version

- On the same 84-memory / 72-query corpus with the same embedder, **all three measured systems keep every expected memory in the top five** (recall@5 1.000). **Echoes puts it first for 0.917 of queries with MRR 1.000**, above mem0's default search (0.861) and OpenViking (0.847). The corpus links each stale rule to its replacement through `supersedeMemory`, as the hard corpus does, so Echoes never returns the obsolete rule (stale rate 0.000) while the two systems that receive both texts return it in every stale query. On the larger and harder corpus in [hard-comparison.md](hard-comparison.md), Echoes has the highest recall@5 and recall@1.
- mem0's **default LLM mode** does the opposite trade: it collapses every duplicate pair (0.000) and removes 2 of 12 stale rules, but recall@1 falls to **0.528**, and the average answer grows to **916 characters**. Writing the corpus costs **84 LLM calls, ~705k tokens and 156 seconds**; Echoes writes the same corpus in 2.6 seconds with no model.
- Both retrieval modes keep the right fact reachable: mem0 default still finds the correct fact group in 97.2% of queries, it just ranks it worse and says much more.
- OpenViking, the closest competitor by positioning, ran on the same corpus: recall@1 **0.847**, recall@5 1.000, MRR 0.954, duplicate rate 0.167, 31 ms and 288 characters per query. It lands between Echoes and mem0's default search, and it does not collapse duplicate twins either.
- Echoes answers in **34 ms** per query on GPU (33.7 ms mean, 58.2 ms p95; 453 ms on CPU before the 0.23.0 vector change), mem0 in **82–96 ms**.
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

Metrics: recall@1, recall@5, MRR, precision@5, duplicate rate (share of queries whose top 5 contains both memories of a duplicate pair), stale rate (share of stale queries that retrieve the old rule), and group recall@5 (a hit when any memory of the expected fact group is retrieved — needed because a system that merges twins can never return both).

### Setup

| | Echoes | mem0 OSS, retrieval-only | mem0 OSS, default |
| --- | --- | --- | --- |
| Version | 0.23.0 | `mem0ai` 3.3.1 | `mem0ai` 3.3.1 |
| Store | SQLite (`:memory:`) | in-process vector store | in-process vector store |
| Retrieval | rank fusion of lexical, identifier and cosine lists, graph boost | dense cosine + BM25 + entity boost (stock `search`) | dense cosine + BM25 + entity boost (stock `search`) |
| Write path | deterministic `addMemory` | `infer: false` | `infer: true` |
| LLM | none | none | `deepseek-v4.1-flash:1017` via Ollama Cloud |
| Embedder | `fast-multilingual-e5-large` (FP32 ONNX, 1024 dim) | same model, same server | same model, same server |
| Top-k | 5 | 5, `threshold: 0` | 5, `threshold: 0` |

All three talked to the same local embedding server, so model quality is held constant. The embedder ran on two RTX 3090s: one `onnxruntime-gpu` worker per card behind a round-robin proxy. GPU vectors matched the CPU `fastembed` reference at cosine 1.000000.

The harness lives in [`bench/competitors/`](../bench/competitors/) and writes `bench/results/echoes-semantic.json`, `bench/results/mem0.json` and `bench/results/mem0-infer.json`.

> `infer: false` is the fair retrieval-only comparison: Echoes has no LLM and cannot extract or merge facts at write time. `infer: true` is mem0's normal mode, where an LLM decides ADD/UPDATE/DELETE for every write. The two mem0 rows answer different questions and should not be collapsed into one number.

> mem0's stock `search` is a hybrid of its own: dense cosine fused with BM25 over lemmatised text and an entity boost. The retrieval-only row above uses it unmodified, which is why it is labelled "default search" and not "vector-only". A mem0 row with keyword and entity paths disabled is in [docs/hard-comparison.md](hard-comparison.md).

> The retrieval table seeds with write-time dedupe disabled so the corpus stays comparable. With dedupe on (default), the same corpus collapses from 84 to 72 memories and the duplicate rate is 0.000 by construction. Group recall@5 on that run is 1.000; see `npm run bench:dedupe`.

## Retrieval results

Same corpus, same embedder, same machine:

| System | recall@1 | recall@5 | group recall@5 | MRR | precision@5 | duplicate rate | stale rate | latency mean / p95 | chars per query |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| no memory | 0 | 0 | 0 | 0 | 0 | — | — | 0 | 0 |
| Echoes, lexical only | 0.917 | 1.000 | — | 1.000 | 0.231 | 0.667 | 0.000 | — | — |
| Echoes, hybrid, CPU (0.20.0) | — | — | — | — | — | — | — | 452.9 / 460.1 ms | — |
| Echoes, hybrid, 2× GPU | 0.917 | 1.000 | 1.000 | 1.000 | 0.233 | 0.403 | 0.000 | 33.7 / 58.2 ms | 201 |
| mem0 OSS, retrieval-only | 0.861 | 1.000 | 1.000 | 0.972 | 0.233 | 0.639 | 1.000 | 82.1 / 257.8 ms | 276.6 |
| mem0 OSS, default LLM | 0.528 | 0.889 | 0.972 | 0.677 | 0.194 | 0.000 | 0.833 | 95.8 / 396.0 ms | 915.5 |
| OpenViking, semantic find | 0.847 | 1.000 | 1.000 | 0.954 | 0.233 | 0.167 | 1.000 | 31.3 / 63.0 ms | 287.9 |

Latency is the full retrieval call including the embedding HTTP request, measured sequentially, one query at a time. It is not a throughput benchmark: the second GPU mostly helps when requests overlap, which this harness does not do.

### Write cost

The same 84 memories, written once each:

| System | Wall time | LLM calls | Prompt tokens | Completion tokens |
| --- | --- | --- | --- | --- |
| Echoes, hybrid | 2.6 s (including GPU embeddings) | 0 | 0 | 0 |
| mem0 OSS, retrieval-only | 21.4 s (including GPU embeddings) | 0 | 0 | 0 |
| mem0 OSS, default LLM | 156.0 s | 84 | 689,099 | 16,436 |

That is ~1.85 s of model time and ~8.2k prompt tokens per remembered fact — the update prompt carries the existing memories mem0 considers related. Echoes spends no model time at all on writes.

mem0 stored **71 of 84** inputs in default mode: 12 duplicate twins were correctly merged, and **1 memory was silently lost** (one Chinese write produced no fact at all). The retrieval-only run stored all 84.

### By category

| Category | Echoes recall@1 | mem0 vector recall@1 | mem0 default recall@1 | Echoes MRR | mem0 default MRR | Echoes dup rate | mem0 default dup rate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 0.167 | 1.000 | — | 0 | 0 |
| paraphrase | 1.000 | 1.000 | 1.000 | 1.000 | — | 0 | 0 |
| russian | 1.000 | 1.000 | 1.000 | 1.000 | — | 0 | 0 |
| chinese | 1.000 | 1.000 | 0.917 | 1.000 | — | 0 | 0 |
| duplicate | 0.500 | 0.500 | 0.083 | 1.000 | — | 1.000 | 0 |
| stale | 1.000 | 0.667 | 0.000 | 1.000 | — | 0.583 | 0 |

`mem0 default` overall MRR 0.677; per-category MRR is omitted where the column would repeat the ranking story.

OpenViking per category: exact 1.000, paraphrase 1.000, Russian 1.000, Chinese 1.000 at recall@1; duplicate 0.417 recall@1 but 1.000 recall@5; stale 0.667 recall@1 and 0.806 MRR. It retrieves the right memory. On the duplicate pairs it ranks a twin first for 0.417 of queries against Echoes' 0.500; on the stale rule Echoes returns the obsolete memory in none of the queries (the corpus links it), while OpenViking ranks the current rule first for 0.667 of them.

### What the numbers say

- **Paraphrase and multilingual queries are solved by the embedder, not by the memory layer.** With a strong multilingual model both systems hit 1.0 in every language category when memories are stored verbatim.
- **Retrieval-only differences are ranking hygiene, not similarity.** With write-time dedupe off, Echoes returns both twins for 0.403 of queries, mem0's default search for 0.639 and OpenViking for 0.167. Echoes puts one of the twins first for all 12 duplicate queries; the pair wins on wording when the embedder sees it as equally close to the deployment memory.
- **mem0's default mode genuinely fixes duplicates.** Every duplicate pair was merged, and 2 of 12 stale rules disappeared while related facts were consolidated. If duplicate suppression is the only goal, the LLM write path works.
- **But it rewrites memories into verbose, cross-referential paragraphs.** By the sixth topic, a stored "fact" reads like *"User's notifications deployment runs through Helm chart 6, continuing the same Helm-based pattern as the billing deployment (Helm chart 1), search deployment (Helm chart 2)…"*. That blurs exact queries: exact-category recall@1 drops from 1.000 to 0.167 while the answer size grows from 209 to 916 characters per query.
- **The right fact is still reachable.** Group recall@5 stays at 0.972: mem0's default mode usually retrieves the correct fact group, it just ranks it below a chattier neighbour and spends 4.4× more context doing it.
- **Write cost is the hidden bill.** 84 writes cost 156 seconds and ~705k tokens, and one of them silently produced nothing. Echoes writes in 2.6 seconds with no model and no data loss.
- **Neither default configuration solves staleness on its own.** Echoes returns the obsolete rule in none of the stale queries, because the corpus links each old rule to its replacement and Echoes applies that link; mem0 default removes 2 of 12, yet never ranks the current rule first (recall@1 0.000). Explicit conflict review is still the way to record a replacement.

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
| LLM required to write | no | only in default mode | yes — the agent is the LLM | yes for extraction | ? |
| Measured on this corpus | yes | yes, both modes | not run | not run | yes, semantic find |

## How each one is built, and who it is for

### Echoes (this repo)

Hooks into six coding agents, stores memory in the database you already run, and injects a compact context block at session start. No daemon, no graph database, no per-write LLM call. Learning is deterministic: the stop hook reads the transcript tail for failure evidence (non-zero exits, failing tests, repeated questions) and asks the agent to record the outcome. Project maps, handoffs, profile, contradictions and team mode are first-class.

Trade-off: retrieval is SQL + trigram + an optional bounded vector rerank, not a dedicated vector database. On very large corpora with heavy paraphrase traffic, a real ANN index will win on latency.

### mem0

The most popular memory layer, and the right comparison point. It extracts facts with an LLM, stores them in a pluggable vector store, and optionally in a graph. Its managed platform and breadth of integrations are real advantages. The trade-off is the write path: every remembered message normally costs an LLM call, extraction quality depends on that model, and the resulting memories can drift away from the user's own wording. The two runs above show both sides: consolidation removes duplicates and some stale rules, at the cost of precise recall and a much larger context.

### Letta

A platform for stateful agents rather than a memory plugin. Memory blocks (always in context), recall memory (conversation history) and archival memory (semantic search) are edited by the agent itself. It is the closest thing to "an agent that remembers everything", but you adopt Letta's runtime, not your existing CLI.

### Zep + Graphiti

Temporal knowledge graphs as a service. Facts are nodes with validity intervals, so "what was true in March" is a query, not a guess. This is the strongest answer to staleness in the group. The cost is infrastructure: a graph database, an extraction pipeline and an LLM in the loop.

### OpenViking

A self-evolving context database that bundles memory, resources and skills behind progressive retrieval levels. It positions itself as the context substrate for coding agents and already lists the same hosts Echoes targets. Two practical differences: AGPL-3.0 rather than MIT, and a context-store service rather than hooks over your existing database.

It was measured here: OpenViking v0.5.7 in Docker, the corpus stored as 84 memory files under one `viking://` directory, embedded with the same local E5 model through an OpenAI-compatible endpoint, summaries generated by `deepseek-v4.1-flash:1017` on Ollama Cloud, and queried with `find` top-5. All 84 files were indexed; the 14 embedding errors in the log were for OpenViking's own template directories (`viking://agent`, `viking://resources` and similar), not for corpus files. The comparison counts its L0 abstracts (288 characters per query). It is the closest measured competitor: better recall than mem0's default search, 31 ms per query, but 38% more context than Echoes and the same blind spot on duplicate twins and stale rules.

### Adjacent, not compared

`langchain-ai/openwiki` (~18k, MIT) generates documentation wikis. Useful next to a memory layer, but it answers "what does this codebase do", not "what did we decide and why".

## Limitations

- **Synthetic corpus.** 84 memories is small. It measures ranking behavior, not task success in a real repository.
- **Two mem0 modes, two questions.** Retrieval-only isolates the vector layer; default mode adds an LLM. Do not compare their recall numbers as if they were the same configuration.
- **Default mode depends on the model.** Its numbers come from `deepseek-v4.1-flash:1017` through Ollama Cloud, one run, mem0's stock prompts. Another LLM would move recall, verbosity and duplicate behaviour.
- **One write was silently lost** in default mode. mem0 returned no fact for `0:chinese`; a larger corpus would be needed to estimate the loss rate.
- **Duplicate recall is structurally capped in default mode.** With the twins merged into one memory, the corpus's "both memories" expectation can never be met; `group recall@5` exists to show that the fact was still found.
- **Same embedder, no E5 prefixes.** All systems embedded raw text without `query:`/`passage:` prefixes, so absolute recall is below what a tuned E5 setup would give. The comparison stays fair because every system is treated identically.
- **Sequential latency.** One query at a time; the dual-GPU setup is not a throughput claim.
- **Only three systems were executed.** Echoes, mem0 and OpenViking ran here. Letta's current memory is an agent-managed filesystem without a retrieval-only search API, and Zep/Graphiti needs a graph database plus an extraction pipeline; their rows are documentation, not measurements.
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

# mem0 default mode (needs an OpenAI-compatible LLM)
MEM0_INFER=1 \
MEM0_LLM_BASE=https://ollama.com/v1 \
MEM0_LLM_KEY=... \
MEM0_LLM_MODEL=deepseek-v4.1-flash:1017 \
BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 \
node run-mem0.mjs
```
