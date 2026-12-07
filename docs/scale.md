# Scale benchmark

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


How search behaves when the database grows from a thousand memories to a hundred thousand. This measures machinery, not embedding quality: vectors are deterministic synthetic 64-dimensional units inserted directly into `embeddings`, and an in-process server returns the query vector. That keeps the run offline and repeatable; the real E5 path is measured in `docs/comparison.md`.

## Setup

- SQLite file databases, one per size, created in a temp directory.
- 1k / 10k / 100k memories, importance drawn uniformly from 0.2–0.9.
- 64-dim synthetic vectors, model `bench-synthetic`.
- 20 planted queries; each query vector is 92% the target memory vector plus noise.
- Lexical latency: `searchMemories` with embeddings disabled.
- Hybrid latency: `searchMemories` with the vector rerank enabled, 5 warm iterations.
- `hybrid capped` uses the shipped default `scanLimit` of 5000; `hybrid full` scans every row.
- Uniform importance is deliberately adversarial: the vector scan orders candidates by importance, so a random-importance corpus hides roughly (N − 5000)/N of the rows from the rerank.

## Results

**Update for 0.23.0 (2026-12-07).** Re-measured at 1,000 and 10,000 memories with the same synthetic vectors: lexical p50 12.1 ms and 31.0 ms, hybrid full-scan p50 37.5 ms and 270.4 ms, unchanged within noise. Recall@5 is back to 1.000 at both sizes for the full scan (1.000 and 0.550 with the 5,000-row cap), the same as the table below. 0.22.0 reported 0.5 and 0.2 here because its final score let importance — random in this benchmark — decide the order among candidates the embedder saw as equally close; 0.23.0 orders by match and breaks ties on importance only when the match is equal. 100,000 memories were not re-run.

| Memories | DB size | RSS | Lexical p50/p95 | Hybrid full p50/p95 | Recall@5 full | Hybrid capped p50 | Recall@5 capped | Session start p50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1,000 | 3.1 MB | 160 MB | 12.8 / 15.9 ms | 36.7 / 37.0 ms | 1.000 | 36.9 ms | 1.000 | 8.5 ms |
| 10,000 | 27.3 MB | 325 MB | 30.6 / 30.7 ms | 268.2 / 271.1 ms | 1.000 | 206.2 ms | 0.550 | 16.4 ms |
| 100,000 | 268.1 MB | 1,219 MB | 238.6 / 240.8 ms | 2861.2 / 2925.7 ms | 1.000 | 1470.3 ms | 0.000 | 34.4 ms |

CJK queries stayed cheap: 7.7 ms at 1k, 17.9 ms at 10k, 35.1 ms at 100k.

Regenerate with:

```bash
npm run bench:scale -- --sizes 1000,10000,100000 --write
```

## What the run found

1. **A real bug at 100k.** `loadVectors` built one `IN (...)` clause for every candidate id. Above the SQLite parameter limit the query failed, the error was swallowed, and semantic search silently returned nothing: 100k recall was 0.0 even with a full scan. Fixed by batching 400 ids per query; there is a regression test in `test/lib/embeddings.test.mjs`. After the fix, full-scan recall is 1.000.
2. **The vector rerank is the scaling bottleneck.** It loads and cosine-scores candidates in JavaScript. At 100k, a full scan is ~2.9 s per query and grows linearly; lexical search is 12× cheaper.
3. **The 5000-row scan cap is a quality cliff, not just a latency knob.** With uniformly random importance, the cap sees 5% of a 100k corpus and recall drops to zero on this adversarial setup. Real memories skew recent or important, so production recall will be better than this table — but the failure mode is silent.
4. **Session-start context stays cheap.** Building the startup block takes 8.5 ms at 1k and 34 ms at 100k; the cost lives in search, not injection.
5. **Storage grows linearly.** 268 MB for 100k synthetic 64-dim vectors. A real 1024-dim model stores roughly sixteen times the vector payload, so plan for ~1 GB at 100k before indexes.

## What to do next

- Keep the working set under ~5k memories per project, or raise `scanLimit` deliberately and watch latency.
- Before raising the cap globally, add a lexical pre-filter: take the top FTS/trigram candidates, then run the vector rerank only on those ids. That turns the scan from corpus-wide into query-wide.
- Above ~10k memories with heavy paraphrase traffic, an ANN index (for example `sqlite-vec`) becomes the honest answer. This pass deliberately did not add one; the numbers above are the input to that decision.

## Caveats

- Synthetic vectors, not E5 embeddings. This measures scan and ranking machinery, not semantic quality.
- Uniform importance is a worst case for an importance-ordered scan.
- One machine, warm cache, sequential queries. Not a throughput benchmark.
- SQLite only; PostgreSQL and MySQL adapters use the same JS scan and will have different I/O characteristics.
