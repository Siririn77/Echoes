# LongMemEval: what is measured, what is not, and what comes next

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


Status: **blocked on the provider daily budget**. Every endpoint of the gateway
(embeddings, rerank, chat) returns `429 daily_limit_exceeded`. Everything below
marked "measured" ran before that limit was reached.

## Measured

| Arm | Dataset | Questions | R@5 | R@10 | NDCG@5 |
| --- | --- | --- | --- | --- | --- |
| FTS5 BM25 | LongMemEval-s | 500 | 0.917 | 0.954 | 0.895 |
| Echoes, lexical | LongMemEval-s | 500 | 0.919 | 0.957 | 0.895 |
| FTS5 BM25 | LoCoMo | 1 977 | 0.844 | 0.912 | 0.755 |
| Echoes, lexical | LoCoMo | 1 977 | 0.864 | 0.925 | 0.768 |
| Echoes, hybrid bge-m3 @0.2 | LoCoMo | 1 977 | 0.800 | 0.899 | 0.680 |
| Echoes, hybrid bge-m3 @0.65 | LoCoMo | 1 977 | 0.865 | 0.924 | 0.766 |

LongMemEval by question type (R@5, lexical): single-session-user 1.000,
single-session-assistant 1.000, knowledge-update 0.981, multi-session 0.855,
temporal-reasoning 0.880, single-session-preference 0.867. The two weak families
are the two that need reasoning across sessions, not lookup.

Answer accuracy: 42 of the first 50 LongMemEval questions correct (84%) under the
official prompts with gpt-4o as reader and judge. **This is not a result**: the
dataset order is not shuffled, the run died at question ~60 on the daily cap, and
the remaining 440 questions have no verdict.

## Not measured

- answer accuracy on all 500 questions;
- the reranker's contribution (`cohere/rerank-v3.5` answers 200 on the gateway
  when the budget allows);
- the hybrid arm on LongMemEval (LoCoMo already says it is a wash at a sane
  threshold);
- mem0 and OpenViking run locally on the same harness, reader and judge.

## Protocol for the next run

Tuning and reporting are split so that the reported number is not the number the
knobs were fitted on.

1. **Dev, 40 questions** (offsets 0–39): sweep k ∈ {3, 5, 10}, rerank on/off,
   and the fusion weights. Retrieval is dumped once per arm
   (`--dump`), so prompt and k variants reuse the same ranking.
2. **Holdout, 110 questions** (offsets 40–149): the single configuration chosen
   on dev runs once. This is the number that gets reported.
3. **Full 500**: only after the holdout confirms the direction.

Metrics: accuracy overall and per question type, plus McNemar against the current
baseline so "better" means something narrower than a point estimate.

## What is expected to move the needle, in order

1. **Cross-encoder reranking of the top 10–50.** The fused order is cheap and
   noisy; a cross-encoder reads query and candidate together. This is the
   standard fix for multi-hop and open-domain misses, which are the two families
   sitting near the floor (0.55 / 0.56 recall@5).
2. **Calibrated fusion** instead of equal-weight RRF: per-source score
   normalisation and weights fitted on dev (logistic regression or LambdaMART
   over BM25, cosine, entity overlap, recency, importance, length).
3. **Turn-level index with session pooling** (max-p or top-k): the evidence is
   usually one turn inside a session, and session-level retrieval cannot express
   "right turn, wrong session".
4. **Query decomposition** for multi-hop and **timestamp normalisation** for
   temporal questions — dates currently live as strings in the session title.

## Defects found while measuring, already fixed

- `embedText` turned a `429`/`5xx` into a silent `null`, so a memory never got a
  vector and nothing counted the loss. Now retries three times with backoff.
- `embedChunks` embedded a single chunk spanning the whole body — the same text
  the memory vector was just computed from — doubling the bill per memory. One
  chunk is now skipped.
- The default `minSimilarity` of 0.2 is wrong for models with a high baseline
  cosine (bge-m3): the semantic list floods the fusion and single-hop recall
  falls from 0.951 to 0.844. 0.65 restores it; the default needs to be per-model
  or adaptive.

## Reproducing

```bash
export ECHOES_EMBED_BASE=... ECHOES_EMBED_KEY=... ECHOES_CHAT_BASE=... ECHOES_CHAT_KEY=...

# corpus without embeddings, kept for reuse
node bench/longmemeval/run.mjs --data /root/lme/lme_s.json --limit 500 --keep \
  --out bench/longmemeval/results-lme-lexical-500.json

# answers + judge, dumping the ranking for later sweeps
node bench/longmemeval/qa.mjs --data /root/lme/lme_s.json --limit 40 --home <home> \
  --dump bench/longmemeval/dump-lexical-40.json --out /tmp/qa-40.json

# the same ranking, reranked, a different k
node bench/longmemeval/qa.mjs --data /root/lme/lme_s.json --limit 40 --home <home> \
  --from bench/longmemeval/dump-lexical-40.json --rerank --k 5 --out /tmp/qa-40-rerank.json
```
