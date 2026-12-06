# Echoes benchmark

Corpus: 12 topics, 84 memories, 72 queries.

| Mode | recall@1 | recall@5 | MRR | precision@5 | duplicate rate | stale rate |
| --- | --- | --- | --- | --- | --- | --- |
| none | 0 | 0 | 0 | 0 | - | - |
| lexical | 0.75 | 1 | 0.917 | 0.233 | 0.667 | 1 |

| Category | queries | recall@1 | recall@5 | MRR |
| --- | --- | --- | --- | --- |
| exact | 12 | 1 | 1 | 1 |
| paraphrase | 12 | 1 | 1 | 1 |
| russian | 12 | 1 | 1 | 1 |
| chinese | 12 | 1 | 1 | 1 |
| duplicate | 12 | 0.5 | 1 | 1 |
| stale | 12 | 0 | 1 | 0.5 |

Session-start context: 930.6 estimated tokens (3350 chars).

`none` is the same corpus with no memory retrieval. `lexical` is the built-in FTS/trigram path. `semantic` requires an embedding provider.
