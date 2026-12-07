//! Deterministic retrieval benchmarks.
//!
//! The runnable harness lives in `src/main.rs`; run it with
//! `cargo run -p echoes-bench`. It seeds an in-memory database with a fixed
//! multilingual corpus, runs lexical search for every query and exits non-zero
//! if any expected memory falls out of the top 10.
