# Hard retrieval benchmark: Echoes vs OpenViking vs mem0

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


A 1000-memory, 200-query retrieval benchmark with near-duplicate traps, negation, stale rules, scope, long bodies, code identifiers and cross-lingual paraphrases. Five configurations run on the same frozen corpus with the same local embedder, three seeds each, every category published including the ones where a system scores zero.

Measured on 2026-12-06 and 2026-12-07 on one workstation (2× RTX 3090, Node 22, Linux, OpenViking 0.5.7 in Docker). Everything ran locally except OpenViking's abstract-writing model (`deepseek-v4.1-flash:1017` through Ollama Cloud), which only shapes what OpenViking returns, not what is stored.

## Short version

- **Echoes finds every expected memory.** Mean recall@5 over three seeds is **1.000** with dedupe off and with dedupe on, against 0.923 (mem0's default search), 0.870 (mem0 vector-only) and 0.868 (OpenViking). All 600 query runs — 200 queries × three seeds — have the expected memory in the top five.
- **It puts it first too.** Recall@1 **0.938** against 0.787 for both vector-only systems and 0.733 for mem0's default search; MRR **1.000**.
- **What is left is the metric, not the ranking.** The first result is a correct memory for all 200 queries; the 0.938 is a ceiling of the multi-hop metric, whose two-memory answers cannot score above 0.5 at rank 1. A definition now ranks first for every code query (recall@1 1.000, against 0.000 before the identifier tier), because memories that contain the constant outrank memories that do not, and path-carrying memories outrank the rest.
- **Long bodies.** The one sentence buried in a 2000-character body comes first for all 15 queries; every other system finds it at most once per seed. This needed splitting bodies at write time into one-to-two-sentence chunks (120 characters): at 480 characters the category was 0.067 at recall@1.
- **Staleness.** The superseded rule is not returned at all: Echoes applies the `supersedes` link at retrieval time and hides the target at the memory level, so no chunk, identifier or wording match can bring it back. Stale rate 0.000 against 1.000 for the three systems that receive the corpus verbatim, at every chunk size. 0.22.0 reached the same metric through a recency weight; since 0.23.0 it does not depend on dates or on chunk size.
- **Speed.** Echoes is 73 ms median per query, faster than mem0 (87–102 ms) and slower than OpenViking (25 ms), at the same answer size (~420 characters per query for every system).
- **What changed to get here.** 0.22.0 replaced max-of-scores with rank fusion over three lists (recall@5 0.748 → 0.925). 0.23.0 made the match decide the order, with linking, wording, recency and importance as tie-breakers only (0.925 → 1.000, recall@1 0.681 → 0.938), split long bodies into smaller chunks, put identifier matches and definition paths first, and cut latency from 190 to 73 ms.

## History

Echoes, dedupe off, mean over three seeds on the same frozen corpus:

| Version | recall@1 | recall@5 | MRR | long-body recall@1 | multi-hop both@5 | latency p50 |
| --- | --- | --- | --- | --- | --- | --- |
| 0.21.0 — lexical score outranks the semantic match | 0.563 | 0.748 | 0.682 | 0.000 | 0.880 | 138 ms |
| 0.22.0 — rank fusion, order still blended with importance and recency | 0.681 | 0.925 | 0.818 | 0.000 | 1.000 | 146 ms |
| 0.23.0 — match decides the order, identifier tier, one-to-two-sentence chunks | **0.938** | **1.000** | **1.000** | **1.000** | **1.000** | 73 ms |

0.22.0 was released and corrected the same day. Its fusion raised recall@5 but its final order let importance and recency decide among the best candidates, which cost first place on the small corpus (0.889 → 0.806), group recall with write-time dedupe (1.000 → 0.833) and the synthetic scale benchmark (1.000 → 0.2 at 10,000 memories). Those four numbers are all back at or above their 0.21.0 values in 0.23.0 except the small-corpus first place, which is 0.847; the reason is in [the small-corpus notes](benchmarks.md).

## Why a second corpus

The first benchmark in [docs/comparison.md](comparison.md) uses 84 memories and 72 queries. It answers "does the machinery work" but not "what happens when the agent has a thousand memories and the right one sits next to dozens of plausible wrong ones". This corpus is built for the second question.

An earlier draft of this corpus was discarded before any number was published. It had two design faults that made its scores meaningless: several memories legitimately answered the same question (every service mentioned a Helm chart in five different memories, so "which chart does X use" had five correct answers and the metric demanded one), and its near-duplicate traps differed only by a number with no cue in the query, which turned them into coin flips. Those results are kept under `bench/results/archive-old-corpus/` and under the `*-invalid.json` names for the runs where Echoes had no working embedder; neither is cited anywhere.

## Corpus

`bench/hard/scenarios.mjs` builds the corpus deterministically. 330 anchors and all 200 queries are fixed; 260 hard negatives are fixed; the remaining 410 noise memories differ per seed. Totals stay at 1000 memories and 200 queries for every seed.

| Category | Queries | Memories | What it probes |
| --- | --- | --- | --- |
| `exact` | 30 | 30 | the query shares terms with the target ("which namespace does X run in") |
| `paraphrase-ru-en` | 13 | 13 | Russian question, English memory; the service name stays in Latin script because that is how engineers write it |
| `paraphrase-zh-ru` | 12 | 12 | Chinese question, Russian memory |
| `multi-hop` | 25 | 50 | two memories are needed at once (who owns the error budget, how often it is reviewed); both must land in the top 5 |
| `near-duplicate-trap` | 25 | 50 | a twin shares the service and almost every word; the query carries the one cue that separates them (pnpm for the mobile client vs npm for the web client, chart in production vs staging, health endpoint vs metrics endpoint) |
| `negation` | 20 | 40 | "X uses pnpm in production" vs "X does not use pnpm in production"; the question is "does X use pnpm in production?" |
| `temporal-stale` | 20 | 40 | an rsync rule from 2024 against a GitOps rule from 2026 linked with `supersedes`; the question says "today" |
| `scoped` | 15 | 30 | the same SLO target stated for this project (99.5x%) and by default (99.4x%); the question says "in this project" |
| `long-body-needle` | 15 | 30 | the timeout value is one sentence in the middle of a 2000-character body whose title does not mention it; a short note talks about the timeout without giving the number |
| `code-identifiers` | 15 | 15 | where `ERR_X_WINDOW` is defined; the path and the constant are the only handle |
| `adversarial-distractor` | 10 | 20 | a decoy shares "release", the service name and a deployment tool but describes a different service |

Each category uses its own aspect of a service (namespace, rollout, local setup, error budget, package manager, chart, port, dependency, deployment method, SLO, migration timeout, retry module, release mechanism), so a question has exactly one correct memory and a miss cannot be explained by "another memory also answered it".

### Hard negatives

For 260 of the 670 non-anchor memories the generator takes an anchor's service and aspect and writes a sentence that shares the vocabulary but not the fact: "X migration timeout is referenced from the on-call runbook", "X production chart is pinned in the platform repository", "X retry tests reference `ERR_X_WINDOW` without calling it". They are never correct answers, and they are the reason a keyword match is not enough.

### Frozen corpus

`bench/hard/freeze.mjs` writes `bench/hard/frozen/{anchors,queries,manifest}.json` before the first run.

| | sha256 |
| --- | --- |
| anchors (330) | `51f25c316734d6b5fc27a239c825b9c4d4cd1581863b5b4a1decfe29469bc3f3` |
| queries (200) | `ba0b633058a19b4d7b4ef80cc1667d6c8754a3162eadc3244feebf9916a693fb` |
| seed 1 memories | `b8f5b3728ca6003e71ac36d0b135b52000f7fec74b72c0fa635559180c807a76` |
| seed 2 memories | `913ac569c0f68d3818911aa79bb27f16db38da01b9e630857803969dba8fe572` |
| seed 3 memories | `e19b4f131277e78587691fab66c0f13f13daf4e222c68c406b5be66272d4552d` |

Every result file stores the hashes it ran against, the fusion constant and the chunk size it ran with. Nothing in `bench/hard/config.mjs` (limit 5, `scanLimit` 5000, `minSimilarity` 0.2, `ngramScanLimit` 2000, `graphBoost` on) changed after the first seed of the final run. The chunk size was chosen by a separate ablation, published below.

## Fairness rules

- **Verbatim seeding.** Every system receives `title` and `body` as written. No LLM extracts, rewrites or merges anything at write time (`infer: false` for mem0, plain files for OpenViking, `addMemory` with dedupe off for the main Echoes row).
- **One embedder.** All systems call the same local server: `fast-multilingual-e5-large`, FP32 ONNX, 1024 dimensions, unit-normalised mean pooling, 512-token window, one worker per GPU behind a round-robin proxy. The proxy counts requests and errors; a run aborts if any embedding call fails or if fewer inputs were embedded than memories stored.
- **Same top-k.** 5 for every system.
- **Native retrieval paths.** Echoes runs its stock `searchMemories`: a rank fusion of the wording, identifier and meaning lists decides which memories are returned, the memory that matches best by meaning is always included, and the returned set is ordered by how well each memory matches (cosine when embeddings are on, wording when they are not). Cosine differences of 0.01 or less count as a tie, broken by a link to a confirmed memory, then wording, then recency, then importance. Identifier queries put identifier matches above other memories, and path-carrying matches above the rest. OpenViking runs its stock `find` over the two directories the corpus was written into. mem0 runs twice: with its default search (dense cosine + BM25 over lemmatised text + entity boost) and with keyword and entity paths disabled, which is the true vector-only control. Each mem0 run uses its own empty vector-store file; the stock `memory` provider otherwise persists to `~/.mem0/vector_store.db` and would mix runs.
- **Coverage is checked, not assumed.** Echoes counts stored memories with an embedding row; mem0 counts unique `benchKey` values and embedding inputs; OpenViking compares indexed files with the expected count and reads its own embedding error counter before and after seeding. All fifteen final runs reached coverage 1.0 with zero embedding errors during the run.
- **Answer size is what the tool returns.** For Echoes that is the title plus the chunk snippet when the answer sits inside a long body (otherwise the body, truncated at 400 characters), which is exactly what the `recall` tool hands to the agent. mem0 and OpenViking are measured on what they return.
- **Supersede semantics belong to Echoes.** The corpus holds a 2024 rsync rule and a 2026 GitOps rule and links them with `supersedes`. Echoes seeds that link through `supersedeMemory`, which marks the older memory `superseded`, and its search excludes superseded targets at the memory level. mem0 and OpenViking receive both texts verbatim and have no equivalent, which is why their stale rate stays 1.000. The metric measures whether a product keeps an obsolete rule out of the answer.
- **Zeros are published.** No category was dropped or reweighted after seeing a result.

## Systems

| | Echoes | mem0 OSS | OpenViking |
| --- | --- | --- | --- |
| Version | 0.23.0 | `mem0ai` 3.3.1 | 0.5.7 (Docker) |
| Store | SQLite (`:memory:`) | in-process vector store | container volume |
| Retrieval | rank fusion of wording, identifier and meaning lists; meaning-first order | dense cosine (+ BM25 + entity boost in default mode) | L0/L1 abstracts, directory-scoped `find` |
| Write path | `addMemory`, dedupe off / on | `infer: false` | file write + abstract generation |
| Chunking at write time | 120-character chunks for bodies over 800 characters | none | abstracts |
| LLM at write time | none | none | `deepseek-v4.1-flash:1017` for abstracts |
| Scope | project + global memories | single user | two directories |
| Dedupe at write time | off (main row) / on (second row) | none | none |

## Metrics

- **recall@1 / recall@5**: the expected memory is the first result / among the first five. For multi-hop, all expected memories must be present.
- **group recall@5**: any memory of the expected group is in the top 5 (relevant when a system merges twins).
- **MRR**: reciprocal rank of the first expected memory, averaged.
- **precision@5**: share of the top 5 that is expected.
- **duplicate rate**: share of trap queries whose top 5 contains both twins.
- **stale rate**: share of stale queries whose top 5 contains the superseded rule. **stale above fresh**: the stale rule ranks above the current one (or the current one is missing).
- **multi-hop both@5**: both halves of a two-memory answer are in the top 5.
- **latency p50 / p95** per query in milliseconds, measured around the search call.
- **chars per query**: characters of title plus what the tool returns, as defined under fairness.

Recall@1 for the multi-hop category cannot exceed 0.5 by construction: each of those queries has two expected memories and rank 1 holds one of them, so the metric counts half a hit. The table below shows it at 0.500 for every system, which is the ceiling.

## Results

Mean over seeds 1–3. Full per-query rows are in `bench/results/hard-*-seed-*.json`; the aggregate is `bench/results/hard-summary.json`.

### Overall

| System | recall@1 | recall@5 | MRR | precision@5 | duplicate rate | stale rate | stale above fresh | multi-hop both@5 | chars per query | latency p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Echoes, dedupe off | **0.938** | **1.000** | **1.000** | **0.225** | **0.110** | **0.000** | 0.000 | **1.000** | 420 | 73 / 106 ms |
| Echoes, dedupe on | **0.938** | **1.000** | **1.000** | **0.225** | **0.110** | **0.000** | 0.000 | **1.000** | 420 | 73 / 106 ms |
| OpenViking, `find` | 0.787 | 0.868 | 0.856 | 0.197 | 0.125 | 1.000 | 0.000 | 0.880 | 441 | **25** / **64** ms |
| mem0, vector-only | 0.787 | 0.870 | 0.857 | 0.197 | 0.125 | 1.000 | 0.000 | 0.880 | 441 | 87 / 311 ms |
| mem0, default search | 0.733 | 0.923 | 0.840 | 0.210 | 0.113 | 1.000 | 0.000 | **1.000** | 424 | 102 / 298 ms |

Bold marks the best value in a column where the difference is meaningful. With dedupe on, Echoes merges nothing on this corpus (0 of 1000 memories), so the two Echoes rows are identical.

### Recall@1 by category

| Category | Echoes, dedupe off | Echoes, dedupe on | OpenViking, `find` | mem0, vector-only | mem0, default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | **1.000** | **1.000** | 1.000 | 1.000 | 0.231 |
| paraphrase-zh-ru | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| multi-hop | 0.500 | 0.500 | 0.500 | 0.500 | 0.500 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | **1.000** | **1.000** | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 1.000 | 1.000 | 1.000 | 0.950 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | **1.000** | **1.000** | 0.000 | 0.000 | 0.000 |
| code-identifiers | **1.000** | **1.000** | 0.000 | 0.000 | 0.333 |
| adversarial-distractor | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |

### Recall@5 by category

| Category | Echoes, dedupe off | Echoes, dedupe on | OpenViking, `find` | mem0, vector-only | mem0, default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | 1.000 | 1.000 | 1.000 | 1.000 | 0.974 |
| paraphrase-zh-ru | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| multi-hop | **1.000** | **1.000** | 0.940 | 0.940 | 1.000 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | **1.000** | **1.000** | 0.067 | 0.067 | 0.000 |
| code-identifiers | **1.000** | **1.000** | 0.267 | 0.289 | 1.000 |
| adversarial-distractor | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |

### MRR by category

| Category | Echoes, dedupe off | Echoes, dedupe on | OpenViking, `find` | mem0, vector-only | mem0, default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | **1.000** | **1.000** | 1.000 | 1.000 | 0.508 |
| paraphrase-zh-ru | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| multi-hop | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 1.000 | 1.000 | 1.000 | 0.975 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | **1.000** | **1.000** | 0.017 | 0.017 | 0.000 |
| code-identifiers | **1.000** | **1.000** | 0.071 | 0.077 | **0.333** |
| adversarial-distractor | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |

### Guards

| Run | stored | embedding inputs, seed / search | embedding errors during run | hashes match frozen corpus |
| --- | --- | --- | --- | --- |
| Echoes dedupe off, seeds 1–3 | 1000 | 1000 embedded, verified in the database | 0 | yes |
| Echoes dedupe on, seeds 1–3 | 1000 (0 merged) | 1000 embedded, verified in the database | 0 | yes |
| mem0 vector-only, seeds 1–3 | 1000 | 1001 / 538 | 0 | yes |
| mem0 default search, seeds 1–3 | 1000 | 1001 / 538 | 0 | yes |
| OpenViking, seeds 1–3 | 1000 indexed | server counter | 0 during seeding (14 pre-existing, from OpenViking's own template directories) | corpus built from the frozen generator |

mem0 embeds 538 inputs for 200 searches because its entity path embeds the extracted entities even when the entity store is a no-op; the search embed itself happens exactly once per query.

### Zero and near-zero categories

Published as measured, none removed:

- Echoes has no category at zero in either recall@1 or recall@5; its 0.938 is the multi-hop metric ceiling.
- OpenViking: long-body-needle 0.000 at recall@1, code-identifiers 0.267 at recall@5.
- mem0 vector-only: long-body-needle 0.000 at recall@1, code-identifiers 0.289 at recall@5.
- mem0 default search: long-body-needle 0.000 at recall@1 and recall@5, paraphrase-ru-en 0.231 at recall@1.

### Diagnostic: cosine alone on the same vectors

Not a system row. Ranking all 1000 memories by plain E5 cosine for every query, with no lexical path, no identifier list and no graph boost, gives recall@5 173/200: 1.000 in every category except long-body-needle (0.067), code-identifiers (0.333) and multi-hop (0.880). Every paraphrase and negation target is rank 1. Echoes now beats that ceiling where it can: it turns 0.865 into 1.000 by adding the identifier list, the wording list and chunk-level vectors, and it does not fall below the cosine ranking anywhere.

### Chunk size ablation

Same corpus, same embedder, same ordering, Echoes with dedupe off, mean over three seeds. `bench/results/hard-sweep-*` holds every run.

| Chunk size | recall@1 | recall@5 | MRR | long-body recall@1 / recall@5 | latency p50 |
| --- | --- | --- | --- | --- | --- |
| 480 characters | 0.792 | 0.935 | 0.881 | 0.067 / 0.133 | 146 ms |
| 240 characters | 0.838 | 0.995 | 0.933 | 0.667 / 0.933 | 156 ms |
| **120 characters** | **0.938** | **1.000** | **1.000** | **1.000 / 1.000** | 73 ms |

The 240 and 480 rows were measured before the identifier tier; the tier adds 0.075 to recall@1 at every chunk size (15 of 200 queries).

The 120-character setting costs 25% more latency per query and about 17 embeddings per 2000 characters at write time. It is the shipped default; `ECHOES_CHUNK_MAX_CHARS` overrides it for an ablation run, and memories already stored keep the chunks they were written with.

## Before (0.21.0)

The same five configurations before Echoes had any of this, for reference. Echoes dedupe off: recall@1 0.563, recall@5 0.748, MRR 0.682, long-body 0.000, multi-hop both@5 0.880, 138 ms. The four other rows are unchanged within noise from the table above, with one exception: mem0's default search ranked the definition in `code-identifiers` first for 0.333 of queries, which it still does.

Echoes, dedupe off, before and after:

| Category | recall@1 0.21.0 | recall@1 0.23.0 | recall@5 0.21.0 | recall@5 0.23.0 |
| --- | --- | --- | --- | --- |
| exact | 1.000 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | 0.000 | **1.000** | 0.000 | **1.000** |
| paraphrase-zh-ru | 0.000 | **1.000** | 0.083 | **1.000** |
| multi-hop | 0.500 | 0.500 | 0.940 | 1.000 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | 0.000 | **1.000** | 1.000 | 1.000 |
| temporal-stale | 1.000 | 1.000 | 1.000 | 1.000 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | 0.000 | **1.000** | 0.067 | **1.000** |
| code-identifiers | 0.000 | **1.000** | 0.267 | **1.000** |
| adversarial-distractor | 1.000 | 1.000 | 1.000 | 1.000 |

The full 0.21.0 per-category tables for all five systems, including OpenViking's and mem0's, are in commit `29c1360` (the 0.22.0 release), which superseded this page's earlier results.

## Reading the results

**What 0.23.0 does.** The returned set comes from three lists — wording, identifiers, meaning — and always includes the memory that matches best by meaning. The set is then ordered by match: cosine when embeddings are on, wording when they are not. A cosine difference of 0.01 or less counts as a tie, and ties are broken by a link to a confirmed memory, then wording, then recency (differences under about a day count as equal), then importance. Identifier queries put identifier matches above other memories and path-carrying matches above the rest.

**Why the tie band is 0.01.** Measured on this corpus with this embedder: negation twins sit 0.019–0.043 apart, cross-lingual targets 0.063–0.094, long-body chunks at 120 characters about 0.02–0.03 against the decoy note. At 480 characters the same chunks sit within ±0.01 of the decoy, which is why coarse chunks leave the category at 0.000 even when the ordering is right. The band is wide enough to keep a one-trigram difference from deciding an order and narrow enough to let the embedder settle the twins it can actually separate.

**Where the remaining first-place losses are.** Nowhere by category. Code identifiers are solved: memories containing the constant outrank memories that do not, and among those, the definition's file path puts it first for all 15 queries. mem0's default search ranks it first for 0.333; the other systems never do. Long-body is perfect. The only gap in recall@1 is the multi-hop metric's ceiling described above.

**Stale rules.** Echoes returns the current rule first and never returns the superseded one: the `supersedes` link hides its target before any list is scored, so no chunk, identifier or wording match can bring it back, and the result depends neither on chunk size nor on dates. The other three systems return the old rule in every stale query (stale rate 1.000) because they receive both texts without supersede semantics. Stale above fresh is 0.000 everywhere.

**Dedupe.** With dedupe on, no memory on this corpus is merged: the guard that requires the two bodies to share their Latin entity tokens stops every templated near-duplicate, and the corpus contains no true duplicates. 0.22.0's 19 wrong merges and the recall@5 loss they caused are gone.

**Latency and context.** Echoes answers in 73 ms p50 / 106 ms p95, faster than mem0 (87–102 ms) and slower than OpenViking (25 ms). The 0.23.0 profile found that 83 ms of the previous 190 ms went to parsing 1,000 vectors from JSON text: vectors are now base64 float32 and load in 6.5 ms, and the query embedding is issued before the SQL work so its round-trip overlaps the lexical scan. What remains is the lexical path — FTS plus the trigram scan over 2,000 rows — at about 50 ms. The answer size is within 5% across systems (420–441 characters), so the context cost is the same.

**What this corpus cannot see.** Every memory here has the same importance and the same default kind; the corpus tests the *match*, not the tie-breakers. The small corpus and the synthetic scale benchmark are where importance and recency were exercised — they are what caught 0.22.0's ordering, and they are why 0.23.0's tie-breakers are ordered as they are.

## Changes and their evidence

In the order they were made, with what each one measured:

| Change | Measured before → after | Notes |
| --- | --- | --- |
| Rank fusion of wording, identifier and meaning lists (0.22.0) | recall@5 0.748 → 0.925 | paraphrase-ru-en 0.000 → 1.000, code-identifiers 0.267 → 1.000 |
| Entity guard on write-time dedupe (0.22.0) | 19 → 0 wrong merges | recall@5 with dedupe on 0.717 → 0.925 |
| Chunk vectors for long bodies (0.22.0) | long-body 0.000 → 0.000 at first place | storage in place, order still hid the chunk |
| Match decides the order (0.23.0) | recall@1 0.681 → 0.938, recall@5 0.925 → 1.000 | negation 0.483 → 1.000, paraphrase 0.385 → 1.000 |
| Identifier tier and path preference (0.23.0) | code-identifiers recall@1 0.000 → 1.000 | a file path in the body puts the definition above notes that mention the constant |
| Base64 vectors and an early embedding request (0.23.0) | p50 182 → 73 ms | 1,000 vectors load in 6.5 ms instead of 83 ms |
| Chunks 480 → 120 characters (0.23.0) | long-body 0.133 → 1.000 at recall@5, recall@1 0.867 → 0.938 | ablation table above |
| Supersede filter and write path (0.23.0) | stale rate 1.000 → 0.000 at 120, 240 and 480 characters | link plus status, applied before chunks are considered |
| Answer-size metric counts the returned snippet (0.23.0) | 565 → 420 characters per query | the tool returns the chunk, not the 2000-character body |

Two experiments were withdrawn after measuring them, and their files are kept:

- **Fusion constant 10 instead of 60.** Identical numbers on seed 1 and a failed unit test: rank fusion turns any score difference, however small, into a fixed rank gap, so noise-level wording differences moved memories.
- **Equal scores share a rank.** Lowered recall@5 from 0.925 to 0.922 on seed 1: a group of identical noise memories then all received the best rank among them and pushed out one correct memory.

## What Echoes should do next

1. **Latency, second pass.** The vector path is fixed; the lexical path (FTS plus the trigram scan over 2,000 rows) is now about 50 ms and the embedding round-trip about 26. A lexical pre-filter before the trigram scan is the next step at larger sizes; the scale benchmark's 10k numbers are the input.
3. **A held-out corpus** built after this design froze, so these numbers are not the ones the design was tuned on.
4. **End-to-end task success**, which is the claim a memory plugin ultimately has to defend: the same agent model doing the same tasks with no memory, with Echoes and with a competitor. The harness in `bench/tasks` is a scaffold with no results.
5. **An embedding-free row**, because embeddings are off by default and most installs start there.

## Limits

- Synthetic corpus. The vocabulary is narrow (30 services, a dozen aspects), which makes hard negatives artificially close and the vocabulary artificially clean.
- Three seeds vary only the 410 noise memories; anchors, hard negatives and queries are identical across seeds, so min–max ranges are narrow by construction.
- The embedder is one model (E5-large, 512-token window, no `query:`/`passage:` prefixes). Cross-lingual and long-body scores would move with a different model or with prefixes; the comparison between systems would not, because they all share the server.
- OpenViking's abstracts are produced by an LLM, so its answer size measures generated text, not stored text.
- Latency includes each system's own overhead (SQLite, in-process store, HTTP to a container) and is not a pure embedding measurement.
- Every memory in this corpus has the same importance; the tie-breakers are exercised by the small corpus, the scale benchmark and the unit tests, not here.
- The stale rule is hidden by a recorded supersede, not by the model. A rule that was replaced without a link or a `consolidate --stale` review stays retrievable.
- The small corpus's first place is 0.847, not 0.889: its stale rule has no date and no supersede link, and its duplicate pair competes with a more important deployment memory, so its duplicate and stale categories reward opposite tie orders. See [benchmarks.md](benchmarks.md).

## Reproduce

```bash
# embedding server: two workers behind a proxy (see bench/competitors/README.md)
node bench/hard/preflight.mjs          # health + 1024-dimension probe, aborts otherwise
node bench/hard/freeze.mjs             # writes the frozen corpus and hashes
node bench/hard/run-echoes.mjs --seed 1 --dedupe off
node bench/hard/run-echoes.mjs --seed 1 --dedupe on
node bench/hard/run-mem0.mjs --seed 1 --mode vector
node bench/hard/run-mem0.mjs --seed 1 --mode hybrid
OPENVIKING_URL=http://127.0.0.1:1933 OPENVIKING_KEY=... python bench/hard/run-openviking.py --seed 1
node bench/hard/summarize.mjs          # bench/results/hard-summary.json + markdown tables
```

`bench/hard/run-all.sh` runs every configuration for seeds 1–3 and stops at the first failure. `ECHOES_CHUNK_MAX_CHARS=240 node bench/hard/run-echoes.mjs --seed 1 --dedupe off --out hard-sweep-240-seed-1.json` reproduces one ablation row.
