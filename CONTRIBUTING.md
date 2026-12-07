# Contributing

## Run it

```bash
git clone https://github.com/Siririn77/Echoes.git
cd Echoes
source scripts/rust-env.sh
cargo test --workspace
cargo run -p echoes-cli --bin echoes -- --help
```

Rust 1.85 or newer (edition 2024). Tests never call a model or an embedding endpoint:
the local embedder is exercised through deterministic unit tests, and benchmarks use
lexical search only.

## What gets merged

- **A bug fix comes with the failing case.** Write the test that fails on the old code
  first, then fix it, then keep both.
- **A retrieval change comes with the benchmark.** `cargo run -p echoes-bench` must stay
  green, and a ranking change should bring the before/after numbers next to it.
- **One fact, one place.** Storage lives in `echoes-store`, ranking in `echoes-search`,
  context in `echoes-context`; the CLI and MCP server stay thin.
- **No secrets in the tree.** Keys come from the environment; tests use temporary homes
  and stub data.

## Before you push

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --release
```

Echoes is single-user. Do not reintroduce team workspaces, shared visibility or roles
without an explicit product decision. Remote storage adapters are not implemented; do
not advertise them until they have tests against a real server.
