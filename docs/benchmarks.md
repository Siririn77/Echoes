# Benchmarks

The benchmark is deterministic and synthetic. It exists to make changes measurable, not to claim a universal ranking.

## Corpus

`bench/scenarios.mjs` builds 12 topics × 7 memories and 6 queries per topic: 84 memories and 72 queries. Categories:

- `exact` — query shares terms with the target memory.
- `paraphrase` — query uses different words ("ship" vs "Kubernetes rollout").
- `russian` — inflected query against Russian memory text.
- `chinese` — Chinese substring query.
- `duplicate` — two near-identical memories; the duplicate rate measures how often both appear in one result set.
- `stale` — an old rule competes with the current one; the stale rate measures how often the old rule is retrieved.

## Metrics

- **recall@1 / recall@5** — share of expected memories retrieved in the top k.
- **MRR** — reciprocal rank of the first expected memory.
- **precision@5** — expected memories divided by returned results.
- **duplicate rate** — share of queries whose top 5 contains two memories from the same duplicate group.
- **stale rate** — share of stale-rule queries where the old memory appears in the top 5.
- **session-start tokens** — estimated tokens of the injected context (3.6 chars/token).

## Run

```bash
npm run bench          # markdown table
npm run bench -- --json
npm run bench:write    # updates bench/results/latest.json and bench/results/README.md
npm run bench -- --semantic   # requires embeddings.enabled + a provider
```

`none` is the same corpus with retrieval disabled; its recall is 0 by construction. `lexical` is the built-in FTS/trigram path. `semantic` repeats the run with the embeddings provider configured in `config.json`.

## Write-time consolidation

Near-identical memories are merged on write by default (`dedupe.mode: "merge"`, threshold 0.92). The retrieval corpus above seeds with `dedupe: false` so its numbers stay comparable; the consolidation run is separate:

```bash
npm run bench:dedupe -- --write
```

On the same 84-memory corpus it still merges all 12 duplicate pairs (84 → 72 active), and the duplicate rate is 0.000 because only one copy exists. Group recall@5 on that run is 0.833 with 0.22.0's ranking and was 1.000 with 0.21.0's: for 2 of the 12 duplicate queries the merged memory is not in the top 5. Protected rules, pinned memories, opposite-polarity statements and facts with different numbers are never merged.

## Scale

`npm run bench:scale` measures lexical and hybrid search at 1k/10k/100k memories on a file database. Results, the `scanLimit` cliff and the `loadVectors` batching bug fixed by the run: [scale.md](scale.md).

## External comparison

`bench/competitors/` runs the same corpus against other memory systems with the same embedder and the same top-k. The competitor rows come from the run of 2026-12-06; the Echoes row was re-measured on 2026-12-07 with Echoes 0.22.0 (same `fast-multilingual-e5-large` model, 2× RTX 3090):

| System | recall@1 | MRR | duplicate rate | latency mean |
| --- | --- | --- | --- | --- |
| Echoes, hybrid | 0.806 | 0.862 | 0.194 | 37 ms |
| mem0 OSS, default search | 0.861 | 0.972 | 0.639 | 82 ms |
| mem0 OSS, default LLM | 0.528 | 0.677 | 0.000 | 96 ms |
| OpenViking, semantic find | 0.847 | 0.954 | 0.167 | 31 ms |

mem0's default mode collapses every duplicate, but writes the corpus with 84 LLM calls, ~705k tokens and 156 seconds, and grows the average answer from 209 to 916 characters. Retrieval-only keeps the vector layer comparable; default mode is a different product decision.

Full tables, per-category numbers and the feature matrix for mem0, Letta, Zep/Graphiti and OpenViking: [comparison.md](comparison.md). Letta, Zep and OpenViking were not executed — they need their own service stacks.

## Interpreting results

- Lexical recall is strong on exact terms and Chinese substrings; paraphrase and stale-rule cases are where semantic retrieval and recency/importance ranking matter.
- **0.22.0's rank fusion costs first place on this corpus.** With the local embedder, recall@5 is unchanged at 1.000, but recall@1 fell from 0.889 to 0.806 and MRR from 0.984 to 0.862. Rank fusion turns each list into ranks, which squeezes the relevance of the best candidates together; the final score then lets importance and recency decide between them. In the duplicate category both twins are in the top five and neither is first.
- Do not compare numbers across machines or corpus versions. Regenerate and commit `bench/results/latest.json` with the change that alters behavior.
- External comparisons (mem0, Letta, Zep) require their own deployments and are not part of CI. Use the same corpus and record the provider/version; a number without a version is not a benchmark.

## CI

`test/bench/bench.test.mjs` pins the corpus shape and checks that lexical retrieval beats the no-memory baseline. It does not assert absolute quality, so it stays stable across ranking tweaks.
