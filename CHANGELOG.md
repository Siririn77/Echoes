# Changelog

## 0.22.0 — 2026-12-06

### Added

- **Chunk embeddings for long bodies.** Schema v8 adds `embedding_chunks`. Bodies longer than 800 characters are split on sentence boundaries into chunks of at most 480 characters with a one-sentence overlap; each chunk is embedded with the title as prefix. Search takes the better of the whole-memory vector and the best chunk and returns that chunk as `snippet` on the result; `recall` uses it instead of a truncated body. `echoes embed` backfills chunk rows for long memories that already have a whole-memory vector.
- **Identifier retriever.** Queries containing constants with underscores, file paths or camelCase names look for an exact match on title or body; those rows form their own ranked list in the fusion.

### Changed

- **Rank fusion replaces max-of-scores.** `searchMemories` now builds three ranked lists — lexical (BM25 and character-gram dice combined, so text is counted once), exact identifiers and cosine — and fuses them with reciprocal rank fusion (k = 60). The top candidate of a query has relevance 1; cosine breaks ties in score. Previously a normalised BM25 score or the flat 0.85 of the trigram fallback outranked a correct semantic match whenever the query shared one token with the wrong memories.
- **Write-time dedupe compares entity tokens.** Two memories are merged only if the sets of Latin tokens of four or more characters in their bodies are identical; templated sentences about different services or owners are no longer merged. Titles are not compared, so duplicates that differ only in a label still merge.
- `searchMemories` results carry `cosine` and `snippet`; `SCHEMA_VERSION` is 8.

### Measured

On the frozen hard corpus (1000 memories, 200 queries, three seeds, the same local embedder, fusion `k` 60, 480-character chunks), mean over seeds: Echoes recall@5 **0.925** with dedupe off and with dedupe on (0.748 and 0.717 in 0.21.0), against 0.923 for mem0's default search, 0.870 for mem0 vector-only and 0.868 for OpenViking. Recall@1 is 0.681 against 0.787 for the two vector-only systems; MRR is 0.818. Write-time dedupe now makes 0 wrong merges on this corpus (19 in 0.21.0). Details: [docs/hard-comparison.md](docs/hard-comparison.md).

### Known limits

- **First place.** Rank fusion works on ranks, which discards how far apart two memories are, and the final order still blends relevance with importance and recency. On the small 84-memory corpus, hybrid recall@1 fell from 0.889 to 0.806. On the hard corpus, a negation twin or another service's memory is first in some queries where cosine alone puts the right one first.
- **Long bodies.** Chunks are stored and searched, but the long-body category stays at 0.000 recall@5 on the hard corpus (0.067 in 0.21.0). A short note that mentions the fact without giving it still outranks the chunk that holds it.
- **With dedupe on**, group recall@5 on the small corpus is 0.833 (1.000 in 0.21.0).
- **Scale.** On the synthetic-vector scale benchmark, hybrid recall@5 at 10,000 memories is 0.2 (1.000 in 0.21.0).
- **Latency.** 146 ms median per query on the hard corpus, the slowest of the measured systems.

## 0.21.0 — 2026-12-06

### Added

- **Write-time consolidation.** `addMemory` merges near-duplicate memories (default threshold 0.92) instead of inserting a second copy; protected rules, pinned memories, opposite-polarity statements, differing numeric facts and other scopes/owners are never merged. Configurable through `dedupe.mode` (`merge`/`warn`/`off`).
- **LLM-assisted consolidation.** `echoes consolidate --mode llm` proposes merged text through an OpenAI-compatible or Ollama endpoint; dry-run by default, `--apply` to write. The write path stays model-free.
- **Scale benchmark.** `npm run bench:scale` measures lexical and hybrid search at 1k/10k/100k memories, the `scanLimit` cliff and the cost of the JavaScript vector scan; results in `bench/results/scale.json` and `docs/scale.md`.
- **Task-success harness (scaffold).** `bench/tasks/` holds the fixture repository and the runner for a 10-task A/B through OpenCode with hidden tests and convention checks (`npm run bench:tasks`). No results are published yet; the runner has not been completed.
- **Hard retrieval benchmark.** `npm run bench:hard:*` runs a frozen 1000-memory, 200-query corpus across eleven categories (exact, cross-lingual paraphrases, multi-hop, near-duplicate traps, negation, stale rules, scope, long-body needles, code identifiers, adversarial distractors) against Echoes, mem0 and OpenViking, three seeds each, with an embedding preflight, coverage guards that abort on any silent embedding failure, and a `stats` counter in the embedding proxy. Results in `bench/results/hard-summary.json`, write-up in `docs/hard-comparison.md`. Headline over three seeds: Echoes recall@5 0.748 (dedupe off) and 0.717 (dedupe on) against 0.868–0.923 for OpenViking and mem0; Echoes is the only configuration whose stale rate is 0.000 (the others return the superseded rule in every stale query). An earlier draft of the corpus with ambiguous answers was discarded; its files are archived, not cited.

### Changed

- `addMemory` returns `mergedInto` and `similarity` when a write is consolidated; `echoes add` prints `merged` for that case.
- `loadVectors` now loads embedding rows in batches of 400. Previously a large candidate set exceeded the SQLite parameter limit, the query failed silently and semantic search returned nothing on large databases.
- `echoes consolidate` accepts `--mode supersede|llm`.

### Known limits

- Consolidation is deterministic and lexical plus optional cosine; it does not understand meaning the way an LLM does. Use `dedupe.mode: "warn"` if the corpus is short and ambiguous.
- The scale benchmark uses synthetic 64-dimension vectors to measure machinery; a real 1024-dimension model stores roughly sixteen times the vector payload.
- Task-success numbers do not exist yet; the harness is a scaffold and should not be cited.

## 0.20.0 — 2026-12-06

### Added

- **Benchmarks.** Deterministic corpus of 84 memories and 72 queries across exact, paraphrase, Russian, Chinese, duplicate and stale-rule cases; lexical baseline, per-category metrics and generated results in `bench/results/`.
- **Host operations.** `echoes hosts --scope user`, `echoes init --uninstall`, per-host context limits, host checks in `echoes doctor`, and persistent OpenCode V2 plugin state.
- **Optional semantic retrieval.** `lib/embeddings.mjs` with Ollama or OpenAI-compatible providers, schema v7 `embeddings` table, cosine rerank inside `searchMemories`, `echoes embed` backfill, and semantic coverage in `echoes efficiency`. Disabled by default.
- **Packaging.** npm `files`, repository metadata, `npm run pack:check`, cross-platform `scripts/run-tests.mjs`, and 100k-row perf test.
- **CI.** GitHub Actions matrix for Node 20/22 on Linux, macOS and Windows; env-gated GitLab jobs for libSQL, CockroachDB and YugabyteDB.
- **Brand and launch assets.** Banner, secondary illustration, logo, social preview, demo GIF and launch copy under `assets/` and `docs/`.

### Changed

- Schema version is now 7; existing databases gain the `embeddings` table on open.
- `npm test` finds test files itself, so it works on Windows without shell globs.
- README leads with the banner, demo and brand section; adds benchmark and semantic-retrieval sections.

### Known limits

- The benchmark is synthetic; it measures retrieval behavior, not real-world task success.
- Semantic retrieval depends on the configured embedding model and scans a bounded candidate set in JS; it is not a vector database.
- Team permissions are cooperative, not cryptographic, and there is no application-level encryption at rest.
- Cursor has no prompt-time context channel; OpenCode stop nudges use its experimental idle hook.
- npm publishing and marketplace packaging require external accounts; the tarball and checklists are prepared.
