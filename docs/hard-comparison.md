# Hard retrieval benchmark: Echoes vs OpenViking vs mem0

A 1000-memory, 200-query retrieval benchmark with near-duplicate traps, negation, stale rules, scope, long bodies, code identifiers and cross-lingual paraphrases. Five configurations run on the same frozen corpus with the same local embedder, three seeds each, every category published including the ones where a system scores zero.

Measured on 2026-12-06 on one workstation (2× RTX 3090, Node 22, Linux, OpenViking 0.5.7 in Docker). Everything ran locally except OpenViking's abstract-writing model (`deepseek-v4.1-flash:1017` through Ollama Cloud), which only shapes what OpenViking returns, not what is stored.

## Update for 0.22.0 (2026-12-07)

The tables and the reading below measure Echoes 0.21.0. Echoes 0.22.0 changes the Echoes row; measured on the same frozen corpus, seeds and embedder (fusion `k` 60, 480-character chunks), mean over three seeds:

| Echoes | recall@1 | recall@5 | MRR | stale rate | multi-hop both@5 | latency p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | |
| 0.21.0, dedupe off (measured below) | 0.563 | 0.748 | 0.682 | 0.000 | 0.880 | 137.6 / 165.2 ms |
| 0.22.0, dedupe off | 0.681 | 0.925 | 0.818 | 0.000 | 1.000 | 145.8 / 174.1 ms |
| 0.22.0, dedupe on | 0.681 | 0.925 | 0.818 | 0.000 | 1.000 | 145.3 / 172.9 ms |

The three competitor rows are unchanged within noise (recall@5 0.868, 0.870 and 0.923). With 0.22.0, every recall@5 miss on the hard corpus is a long-body needle (15 of 200 queries, 0.000 for this category against 0.067 in 0.21.0). The per-category write-up for 0.22.0 is still to be done; the aggregate is in `bench/results/hard-summary.json`.

## Short version

Five configurations, one frozen corpus of 1000 memories and 200 queries, three seeds, the same local E5 vectors everywhere. Mean recall@5: **mem0 default search 0.923**, **mem0 vector-only 0.870**, **OpenViking 0.868**, **Echoes dedupe off 0.748**, **Echoes dedupe on 0.717**. Recall@1: OpenViking and mem0 vector-only 0.787, mem0 default search 0.733, Echoes 0.563 (dedupe off) and 0.537 (dedupe on).

- **Echoes loses on raw recall and the loss is concentrated.** Cross-lingual paraphrases: 0.000 recall@5 against 1.000 for every other system. Negation: the correct memory is in the top 5 (recall@5 1.000) but never first (recall@1 0.000 against 1.000). Code identifiers: 0.267. Everything else — exact, near-duplicate traps, stale rules, scope, adversarial distractors — is 1.000 at recall@5.
- **The cause is Echoes' score fusion, not its embedder.** Cosine alone on the same vectors ranks every paraphrase and negation target first and puts the expected memory in the top 5 for 173 of 200 queries. Echoes normalises BM25 scores to 0–1 and gives every trigram-fallback row a flat 0.85, while an E5 cosine for a correct answer sits around 0.8. Whenever the query shares one token with the wrong memories (the service name in a Russian question, the word "does" in a negation question), the lexical score wins.
- **Echoes is the only system that never returns the superseded rule.** Stale rate 0.000 against 1.000 for all four other configurations; the stale rule never ranks above the current one anywhere (stale above fresh 0.000). It is also the second fastest at p95 (165 ms) behind OpenViking (65 ms) and ahead of both mem0 rows (305 and 332 ms).
- **Write-time dedupe costs recall on this corpus.** With dedupe on, 19 of 1000 memories are merged at the default threshold and all 19 merges join two different services whose templated sentences differ only by the service name (Dice 0.92–0.94). The corpus contains no true duplicates, so none of the merges is correct, and recall@5 drops from 0.748 to 0.717.
- **Three categories are hard for almost everyone.** Long-body needles: at most 0.067; no system splits a 2000-character body, so the one sentence that holds the answer is averaged away with the other ~25. Code identifiers: 0.267–0.289 for Echoes, OpenViking and mem0 vector-only; only mem0's default search reaches 1.000. Multi-hop: both halves in the top 5 for 0.84–0.88 of queries, 1.000 for mem0's default search.
- **Nothing in Echoes was changed after the first seed** to improve any of this. The fixes this benchmark points at are listed at the end.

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

Every result file stores the hashes it ran against. Nothing in `bench/hard/config.mjs` (limit 5, `scanLimit` 5000, `minSimilarity` 0.2, `ngramScanLimit` 2000, `graphBoost` on) changed after the first seed of the final run.

## Fairness rules

- **Verbatim seeding.** Every system receives `title` and `body` as written. No LLM extracts, rewrites or merges anything at write time (`infer: false` for mem0, plain files for OpenViking, `addMemory` with dedupe off for the main Echoes row).
- **One embedder.** All systems call the same local server: `fast-multilingual-e5-large`, FP32 ONNX, 1024 dimensions, unit-normalised mean pooling, 512-token window, one worker per GPU behind a round-robin proxy. The proxy counts requests and errors; a run aborts if any embedding call fails or if fewer inputs were embedded than memories stored.
- **Same top-k.** 5 for every system.
- **Native retrieval paths.** Echoes runs its stock `searchMemories` (lexical + trigram fallback + cosine rerank + graph boost) with the project scope. OpenViking runs its stock `find` over the two directories the corpus was written into. mem0 runs twice: with its default search (dense cosine + BM25 over lemmatised text + entity boost) and with keyword and entity paths disabled, which is the true vector-only control. Each mem0 run uses its own empty vector-store file; the stock `memory` provider otherwise persists to `~/.mem0/vector_store.db` and would mix runs.
- **Coverage is checked, not assumed.** Echoes counts stored memories with an embedding row; mem0 counts unique `benchKey` values and embedding inputs; OpenViking compares indexed files with the expected count and reads its own embedding error counter before and after seeding. All fifteen final runs reached coverage 1.0 with zero embedding errors during the run.
- **Zeros are published.** No category was dropped or reweighted after seeing a result.

## Systems

| | Echoes | mem0 OSS | OpenViking |
| --- | --- | --- | --- |
| Version | 0.21.0 | `mem0ai` 3.3.1 | 0.5.7 (Docker) |
| Store | SQLite (`:memory:`) | in-process vector store | container volume |
| Retrieval | lexical + cosine rerank, graph boost | dense cosine (+ BM25 + entity boost in default mode) | L0/L1 abstracts, directory-scoped `find` |
| Write path | `addMemory`, dedupe off / on | `infer: false` | file write + abstract generation |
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
- **chars per query**: characters of title + body returned per query (OpenViking: the abstracts it returns).

## Results

Mean over seeds 1–3, with min–max in parentheses. Full per-query rows are in `bench/results/hard-*-seed-*.json`; the aggregate is `bench/results/hard-summary.json`.

### Overall

| System | recall@1 | recall@5 | MRR | precision@5 | duplicate rate | stale rate | stale above fresh | multi-hop both@5 | chars per query | latency p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Echoes, dedupe off | 0.563 (0.563–0.563) | 0.748 (0.743–0.752) | 0.682 (0.681–0.683) | 0.173 | 0.120 | **0.000** | **0.000** | 0.880 | 424.5 | 137.6 / 165.2 ms |
| Echoes, dedupe on | 0.537 (0.537–0.537) | 0.717 (0.710–0.725) | 0.656 (0.655–0.658) | 0.166 | 0.120 | **0.000** | **0.000** | 0.840 | 423.8 | 135.0 / 162.6 ms |
| OpenViking, `find` | **0.787** (0.787–0.787) | 0.868 (0.863–0.873) | 0.856 (0.855–0.858) | 0.197 | 0.125 | 1.000 | 0.000 | 0.880 | 441.3 | **25.7 / 64.5 ms** |
| mem0, vector-only | **0.787** (0.787–0.787) | 0.870 (0.868–0.873) | **0.857** (0.856–0.858) | 0.197 | 0.125 | 1.000 | 0.000 | 0.880 | 441.2 | 86.2 / 304.7 ms |
| mem0, default search | 0.733 (0.733–0.733) | **0.923** (0.920–0.925) | 0.840 (0.839–0.841) | **0.210** | 0.113 | 1.000 | 0.000 | **1.000** | 423.7 | 105.8 / 332.2 ms |

Group recall@5 is in the JSON files; in the aggregate it differs from recall@5 by less than 0.01 and is omitted here.

### Recall@1 by category

| Category | Echoes dedupe off | Echoes dedupe on | OpenViking | mem0 vector-only | mem0 default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | **0.000** | **0.000** | 1.000 | 1.000 | 0.231 |
| paraphrase-zh-ru | **0.000** | **0.000** | 1.000 | 1.000 | 1.000 |
| multi-hop | 0.500 | 0.500 | 0.500 | 0.500 | 0.500 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | **0.000** | **0.000** | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 0.950 | 1.000 | 1.000 | 0.950 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| code-identifiers | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| adversarial-distractor | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |

### Recall@5 by category

| Category | Echoes dedupe off | Echoes dedupe on | OpenViking | mem0 vector-only | mem0 default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | **0.000** | **0.000** | 1.000 | 1.000 | 0.974 |
| paraphrase-zh-ru | **0.083** | **0.028** | 1.000 | 1.000 | 1.000 |
| multi-hop | 0.940 | 0.920 | 0.940 | 0.940 | 1.000 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 0.950 | 1.000 | 1.000 | 1.000 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | **0.067** | **0.067** | **0.067** | **0.067** | **0.000** |
| code-identifiers | 0.267 | 0.267 | 0.267 | 0.289 | 1.000 |
| adversarial-distractor | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |

### MRR by category

| Category | Echoes dedupe off | Echoes dedupe on | OpenViking | mem0 vector-only | mem0 default search |
| --- | --- | --- | --- | --- | --- |
| exact | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |
| paraphrase-ru-en | 0.000 | 0.000 | 1.000 | 1.000 | 0.508 |
| paraphrase-zh-ru | 0.018 | 0.007 | 1.000 | 1.000 | 1.000 |
| multi-hop | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| near-duplicate-trap | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| negation | 0.500 | 0.500 | 1.000 | 1.000 | 1.000 |
| temporal-stale | 1.000 | 0.950 | 1.000 | 1.000 | 0.975 |
| scoped | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| long-body-needle | 0.013 | 0.017 | 0.017 | 0.017 | 0.000 |
| code-identifiers | 0.061 | 0.061 | 0.071 | 0.077 | 0.333 |
| adversarial-distractor | 1.000 | 0.900 | 1.000 | 1.000 | 1.000 |

### Guards

| Run | stored | embedding inputs, seed / search | embedding errors during run | hashes match frozen corpus |
| --- | --- | --- | --- | --- |
| Echoes dedupe off, seeds 1–3 | 1000 | 1000 embedded, verified in the database | 0 | yes |
| Echoes dedupe on, seeds 1–3 | 981 (19 merged) | 981 embedded, verified in the database | 0 | yes |
| mem0 vector-only, seeds 1–3 | 1000 | 1001 / 538 | 0 | yes |
| mem0 default search, seeds 1–3 | 1000 | 1001 / 538 | 0 | yes |
| OpenViking, seeds 1–3 | 1000 indexed | server counter | 0 during seeding (14 pre-existing, from OpenViking's own template directories) | corpus built from the frozen generator |

mem0 embeds 538 inputs for 200 searches because its entity path embeds the extracted entities even when the entity store is a no-op; the search embed itself happens exactly once per query.

### Zero and near-zero categories

Published as measured, none removed:

- Echoes (both modes): paraphrase-ru-en 0.000, paraphrase-zh-ru 0.083 / 0.028, long-body-needle 0.067, code-identifiers 0.267.
- OpenViking: long-body-needle 0.067, code-identifiers 0.267.
- mem0 vector-only: long-body-needle 0.067, code-identifiers 0.289.
- mem0 default search: long-body-needle 0.000.

### Diagnostic: cosine alone on the same vectors

Not a system row. Ranking all 1000 memories by plain E5 cosine for every query, with no lexical path and no graph boost, gives recall@5 173/200: 1.000 in every category except long-body-needle (0.067), code-identifiers (0.333) and multi-hop (0.880). Every paraphrase and negation target is rank 1. This is what the shared embedder can do; the gap between it and Echoes is the gap between cosine and Echoes' fused score.

## Reading the results

**Recall.** The vector-first systems win on raw recall and they win it in three places: cross-lingual paraphrases, negation and code identifiers. mem0's default search adds BM25 to cosine and gains recall@5 (0.923 vs 0.870) while losing recall@1 (0.733 vs 0.787): the keyword path brings more correct memories into the top 5 and puts more wrong ones at the top. OpenViking and mem0 vector-only are indistinguishable on this corpus (0.868 vs 0.870 recall@5) because both are cosine over the same vectors; OpenViking's L0/L1 abstracts change what it returns (441 characters, same as mem0's title + body) but not which memory it picks.

**Why Echoes loses the paraphrase and negation queries.** For "Как выходят новые версии сервиса uploads?" Echoes returns two noise memories and three short `uploads` memories; the target "New uploads versions are shipped through a Kubernetes rollout" is not in the top 5. Its FTS path matches the token `uploads`, normalises the BM25 ranks so the best row gets 1.0, and short rows win BM25. The cosine path adds the target at roughly 0.8 and cannot overtake rows already at 0.9–1.0. For the Chinese question the trigram fallback gives every memory that shares any trigram a flat 0.85, which is above the target's cosine. For "Does payments use pnpm in production?" the twin "payments does not use pnpm in production" matches both `does` and `use` and outranks the correct "payments uses pnpm in production" lexically; the correct memory is at rank 2 in every seed. The embedder is not the bottleneck: with cosine alone every one of these targets is rank 1.

**Stale rules.** Every system except Echoes returns the 2024 rsync rule in the top 5 for every stale query. Echoes does not: its score multiplies relevance by a recency term with a 90-day half-life, and the GitOps rule is dated 2026 against the rsync rule's 2024, so the old rule falls out of the top 5. No system ever ranks the stale rule above the current one, so the `supersedes` link is not what decides this; recency is.

**Write-time dedupe.** With dedupe on, 19 memories disappear into another memory. Each merge joins two anchors about different services whose sentences come from the same template and differ only by the service name: "The risk deployment runs in namespace risk-prod on the shared-eu cluster" into "The auth deployment runs in namespace auth-prod…" (Dice 0.923), four Russian Docker Compose memories into one, an error-budget owner into another service's, a GitOps rule into another service's. The existing guards (different numbers, opposite polarity, different scope) do not fire because the texts share every number and every scope; they differ by a proper noun. The corpus has no true duplicates, so all 19 merges are wrong, and recall@5 drops by 0.031. The near-duplicate trap twins were correctly left alone. Dedupe on is Echoes' default, so this is the row that describes a stock installation.

**Long bodies.** Every system stores the 2000-character handbook as one unit and embeds it whole; the one sentence with the timeout is averaged with about 25 filler sentences, and a short note that mentions the timeout without giving the number outranks it everywhere. One query per seed finds the needle (Echoes, OpenViking and mem0 vector-only), mem0's default search never does. Nothing here chunks bodies at write time, and until something does, this category will stay near zero.

**Code identifiers.** Four configurations land at 0.267–0.289 recall@5. The constant `ERR_ANALYTICS_WINDOW` is tokenised into `ERR`, `ANALYTICS` and `WINDOW`, so the hard negatives "analytics retry tests reference ERR_ANALYTICS_WINDOW without calling it" match it as well as the real definition, and they are shorter. mem0's default search reaches 1.000; its BM25 runs over a lemmatised whitespace-tokenised text and the exact-token match on the constant evidently outweighs the shorter hard negatives. This is the one place where a keyword path beats everything else, and Echoes' own lexical path does not.

**Multi-hop.** Both halves land in the top 5 for 0.84–0.88 of queries in four configurations and for all of them in mem0's default search. When one half is missing from Echoes' or OpenViking's top 5, it is always the owner memory (3 of 25 queries per seed): "The notifications error budget is owned by team core" competes with the cadence memory "…is reviewed every 7 days", with other services' error-budget memories and with the hard negative "error budget policy is linked from the team handbook"; "who owns" is the only handle on it.

**Traps and duplicates.** Every system puts the right twin first in every seed (recall@1 1.000): the cue in the question ("mobile client", "in production", "health endpoint") is enough for cosine alone, so the trap category is solved and is kept because it proves the corpus is not ambiguous. Duplicate rate is 0.113–0.125 for every configuration: all of them return both twins in the top 5 for about one query in eight. Echoes' retrieval-time duplicate handling did not merge twins, which is correct, and its write-time dedupe did not merge them either.

**Latency and context.** OpenViking is fastest (p50 26 ms, p95 65 ms) because `find` runs inside the container against an index it has already built; Echoes answers in 138 / 165 ms with a JavaScript cosine scan over 1000 vectors plus FTS; mem0 in 86–106 / 305–332 ms. Characters per query are within 4% of each other for every system because they all return title + body (or an abstract of the same length); no system pads answers.

### What Echoes should do next

None of these was done during the benchmark; each would change the system being measured.

1. Calibrate the fusion: rank-based fusion or a lexical score scaled into the cosine range instead of `max(lexical, cosine)`, and no flat 0.85 for trigram rows. The cosine oracle shows 0.865 recall@5 is reachable with the vectors Echoes already stores.
2. Guard write-time dedupe against different proper nouns: when the two texts differ in an identifier or service name, do not merge. The 19 merges above would all be blocked by that rule.
3. Chunk long bodies at write time (or embed the first sentence of each paragraph separately) so a fact buried in a handbook is retrievable.

## Limits

- Synthetic corpus. The vocabulary is narrow (30 services, a dozen aspects), which makes hard negatives artificially close and the vocabulary artificially clean.
- Three seeds vary only the 410 noise memories; anchors, hard negatives and queries are identical across seeds, so min–max ranges are narrow by construction.
- The embedder is one model (E5-large, 512-token window, no `query:`/`passage:` prefixes). Cross-lingual and long-body scores would move with a different model or with prefixes; the comparison between systems would not, because they all share the server.
- OpenViking's abstracts are produced by an LLM, so its "chars per query" measures generated text, not stored text.
- Latency includes each system's own overhead (SQLite, in-process store, HTTP to a container) and is not a pure embedding measurement.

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

`bench/hard/run-all.sh` runs every configuration for seeds 1–3 and stops at the first failure.
