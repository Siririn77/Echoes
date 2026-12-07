# Benchmarks

`crates/echoes-bench` runs a deterministic lexical benchmark over a fixed
multilingual corpus (`cargo run -p echoes-bench`). It is a regression gate for
recall@1, recall@5 and MRR, not a research measurement. `bench/results/` keeps the measured output of the
pre-rewrite Node harness as historical data; see the banner on the documents in
`docs/`. Do not present these numbers as results of the Rust port.

The harness seeds an in-memory database with a fixed corpus, runs
`search_memories` with embeddings off for the lexical baseline, and exits non-zero
when an expected memory leaves the top 10. Extend the corpus in
`crates/echoes-bench/src/main.rs`; keep it deterministic and pin the model id next
to any semantic result.
