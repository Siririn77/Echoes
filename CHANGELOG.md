# Changelog

## Unreleased — Rust rewrite

### Changed

- **The implementation is Rust.** Nine crates replace the Node runtime; `bin/`, `lib/`,
  `server/`, `hooks/`, `test/`, the npm manifests and the Node benchmark harness are gone.
  The `echoes` binary serves the CLI, the MCP transport and the hooks.
- **Single-user only.** Team workspaces, roles, shared visibility and `workspace_*`
  actions are removed. The schema keeps the old columns for compatibility, but the
  public surface no longer offers them.
- **Local embeddings by default.** `multilingual-e5-small` runs through FastEmbed/ONNX,
  stores 384-dimensional vectors in SQLite and adds a cosine arm to hybrid search.
  MCP writes embed when the model is cached; CLI writes stay fast and are backfilled by
  `echoes embed`. Without the model search degrades to FTS5, stemming and CJK grams.
- **SQLite is the only storage backend.** libSQL, PostgreSQL, MySQL and MariaDB adapters
  are not implemented in this port.

### Added

- `cargo run -p echoes-bench` — deterministic multilingual lexical benchmark with
  recall@1, recall@5 and MRR.
- Links, episodes, injections, consolidation, expiry, backup and pruning are implemented
  in `echoes-store` and exposed through both the CLI and the `memory` tool.


## 0.25.0 — 2026-12-07

### Added

- **Facts at write, not transcripts after the fact.** `lib/facts.mjs` extracts atomic facts with an
  injected chat function, then decides per fact: add, supersede or skip. Superseded facts keep their row
  and get a closed interval instead of disappearing.
- **`echoes cycle`** — one command for the whole loop: distill raw episodes into memories, queue graph
  proposals from shared entities, then run maintenance. `--llm` switches the distiller from rules
  (1.5% of episodes yield a fact) to a model (2.4 facts per episode, 8–9 s each).
- **Signed edges and a review queue.** A supersede or an explicit `link --why` writes a curated edge; a
  similarity guess becomes a proposal. `memory(action="links"|"link_accept"|"link_reject")` exposes the
  queue where the agent works, and the session-start block names it. Measured reason: 46 380 machine
  edges took recall@5 to 0.111, while 12 hand-written edges raised it from 0.625 to 0.875.
- **Hermes memory provider** (`integrations/hermes/`): the Python provider slot, bridged to the same
  CLI, so Hermes and the coding agents share one store.
- **`echoes update`** — compares the installed copy with its source (git branch or registry), caches the
  verdict for a day, and never pulls without `--apply`. The nightly maintenance pass runs the same check.

### Changed

- **Storage budget.** Bodies are capped at `limits.maxBodyChars` (20 000), the journal stores a body hash
  instead of a copy, and the trigram index only holds bodies up to 600 characters. On the same 16 543
  rows the database went from 1.4 GB to 347 MB, and the same rows as short facts weigh 45 MB.
- **The trigram index is contentless**, so `DELETE`/`UPDATE` reach it directly; existing databases are
  migrated on open.

### Fixed

- **CI was red on every commit.** `engines` promised Node 20.11 while the default SQLite driver
  (`node:sqlite`) ships from 22.5, so every job on Node 20 failed at the first database open. The
  requirement is now `>=22.5`, the matrix runs Node 22 on Linux and macOS plus Node 24 on Linux, and
  Windows is out until someone debugs the suite on a real Windows machine — the README says so.
- `distillBatchLimit` was never read from config, and `checkHours: 0` was parsed as 24.

## 0.24.0 — 2026-12-07

### Fixed

- **MySQL 8 connects again.** `mysql:8` defaults to `caching_sha2_password`, and `mysql2` will not fetch
  the server's RSA key over plain TCP unless asked, so every fresh MySQL 8 install failed the first
  connection with an authentication error. `allowPublicKeyRetrieval` is on for non-TLS connections and
  can be turned off explicitly.
- **MariaDB 11.7+ accepts the schema.** `VECTOR` became a reserved word when MariaDB added its native
  vector type, so `CREATE TABLE embeddings (… vector TEXT …)` no longer parsed. The column is quoted on
  the mysql dialect in the DDL and in every vector query.
- **CockroachDB counts are numbers.** `pg` returns `int8` as a string, so `successCount` arrived as `'1'`
  there and as `1` elsewhere; `rowToMemory` now coerces numeric columns at the row boundary.
- **Re-adding a memory with a higher importance promotes it.** The exact-duplicate path returned the old
  row untouched, so an agent that "confirmed" a rule with `importance: 0.95` still had `0.5` stored and
  no warning. Pins and tags merge too.
- **Flagged memories are hidden from search.** A memory that matches the injection patterns is now
  excluded from `search` unless `include_suspicious: true` is passed; `get` by explicit id still returns
  it. Previously the flag guarded the session-start block only, and search served it as an ordinary row.

### Added

- **Task benchmark** (`bench/tasks/v2`): 40 small repositories in 8 families, each with a failing suite,
  a hidden acceptance test, a gold fix and a memory pack. `npm run tasks:verify` proves red-before and
  green-after for all 40; `npm run tasks:run` runs the two arms; `tasks:report` aggregates; `tasks:isolation`
  checks there is no cross-project leak. First result: pass@1 is a tie at 40/40 in both arms (three
  no-memory failures on the first pass passed on re-run, so that gap was variance); the memory arm used
  5.4 vs 6.1 API calls and 130 748 vs 149 009 tokens, a difference inside noise at n = 40. Design and
  caveats: `docs/tasks-benchmark.md`.
- **`docs/backends.md`**: the measured backend matrix, the reproduction commands, and what running them
  found.
- **Public benchmarks** (`bench/longmemeval`, `bench/locomo`): LongMemEval (500 questions, 23 867
  sessions) and LoCoMo (1 977 questions), scored as session retrieval against the datasets' own evidence,
  no judge model. On LongMemEval the lexical path ties BM25 (0.919 vs 0.917 R@5, McNemar p = 0.63); on
  LoCoMo it wins significantly (0.864 vs 0.844, p < 0.0001), almost entirely on temporal questions
  (0.883 vs 0.835). Embedding mode is not measured: no GPU on this host. `docs/public-benchmarks.md`.

## 0.23.0 — 2026-12-07

### Changed

- **The match decides the order.** `searchMemories` no longer sorts results by a score that blended relevance with importance, recency and scope. The returned set is still chosen by agreement across the wording, identifier and meaning lists, plus one guarantee: the memory that matches best by meaning always gets a slot, so a fact buried in a long body is no longer crowded out by several memories that agree on wording. The set is then ordered by how well each memory matches — cosine when embeddings are on, wording when they are not. Cosine differences of 0.01 or less count as a tie, and ties are broken by a link to a confirmed memory, then wording, then recency (differences under about a day count as equal), then importance. When the query contains an identifier — a constant, a path, a camelCase name — memories that contain it rank above memories that do not, and among those that do, the ones that also contain a file path rank first; that is what puts a definition above notes that only mention the constant. `score` is still reported as before (the injection-worthiness blend) but no longer decides the order.
- **Vectors load about twelve times faster.** Embeddings and chunk vectors are stored as base64-encoded float32 instead of JSON text; the old JSON rows still decode. Loading 1,000 vectors fell from 83 ms to 6.5 ms.
- **The query embedding starts before the SQL work.** The embedding request is issued as soon as the query arrives, so the HTTP round-trip overlaps the lexical and trigram scans instead of following them. Together with the vector change, one hard-corpus query fell from 190 ms to 73 ms median.
- **Chunk embeddings are finer.** `CHUNK_MAX_CHARS` goes from 480 to 120 characters (one to two sentences, with a one-sentence overlap), which is what makes a fact buried in a long body rank first. The value is recorded in every benchmark result and can be overridden with `ECHOES_CHUNK_MAX_CHARS` for ablation; memories already stored keep the chunks they were written with.
- **A superseded memory is not returned.** Every candidate query now requires that no active memory supersedes the candidate in the same scope, owner and visibility, so an old rule cannot come back through a chunk, an identifier match or a wording match. The exclusion happens at the memory level, before chunks are considered. `includeInactive: true` still returns the history. Chains are followed through inactive middle memories.
- **Explicit supersede operations.** `supersedeMemory(oldId, newId)` sets the old memory to `superseded`, stamps `valid_to`, records the `supersedes` link and writes the event; `linkMemories(..., { apply: true })` does the same from a link. `updateMemory`'s existing `supersedes` option and `importMemory`'s key-slot replacement now record the link as well, so the graph is complete on every write path. The database still refuses two active memories on one key.
- **`echoes consolidate --stale`.** Dry run by default: it lists old-versus-new contradictions from the existing conflict detector, requires the two bodies to differ only by negation or auxiliary words, skips protected and pinned memories, and with `--apply` supersedes the older member of each listed pair.

### Measured

Hard corpus, mean over three seeds, same embedder, same frozen 200 queries: Echoes recall@5 **1.000** (0.925 in 0.22.0, 0.748 in 0.21.0) — every expected memory in the top five — recall@1 **0.938** (0.681 and 0.563), MRR **1.000** (0.818 and 0.682). The first result is a correct memory for all 200 queries; the 0.938 is the multi-hop metric's ceiling. The buried-answer category goes from 0.000 to 1.000 in the top five, a definition that two notes only mention now ranks first, and both halves of every multi-hop answer are in the top five. The superseded rule is never returned (stale rate 0.000 against 1.000 for the systems that receive the corpus verbatim). Latency p50 is 73 ms, faster than mem0 and slower than OpenViking.

Small corpus with the local embedder: recall@5 1.000, recall@1 0.917 (0.806 in 0.22.0, 0.889 in 0.21.0), MRR 1.000. Write-time dedupe on: group recall@5 1.000 again (0.833 in 0.22.0). Scale benchmark: recall@5 1.000 at 1,000 and 10,000 memories again (0.5 and 0.2 in 0.22.0).

### Known limits

- **The small corner cases are decided by explicit signals.** The 84-memory corpus links its stale rule to its replacement and its duplicate pairs are decided by wording; a corpus that gave its old rule neither a link nor a date, and expected importance to override a better match, would reward the ordering this release removed.
- **Superseding is explicit.** Echoes hides a memory only when another active memory supersedes it in the same scope, or when the older one is marked by `consolidate --stale`. A rule that was simply replaced without a recorded supersede stays retrievable; there is no way to guess obsolescence from text alone.
- **Latency** is 73 ms median on the hard corpus, faster than mem0's 87–102 ms and slower than OpenViking's 25 ms; the lexical path (FTS plus the trigram scan) is the remaining cost. Long bodies cost about 17 embeddings per 2,000 characters at write time.
- **The hard corpus gives every memory the same importance**, so it cannot test how importance competes with the match; the scale benchmark and the unit tests cover that.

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
