# Changelog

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
