# Distribution

Echoes is MIT-licensed. These steps prepare a release; publishing requires the
corresponding account.

## Brand assets

- `assets/banner.webp` — README hero banner.
- `assets/water.webp` — secondary README illustration.
- `assets/logo.png`, `assets/logo-round.png`, `assets/logo-256.png`, `assets/logo-64.png` — the mark at different sizes.
- `assets/social-preview.png` — 1280×640 card for the repository social preview setting.

## Binary

```bash
source scripts/rust-env.sh
cargo build --release
install -m 755 target/release/echoes ~/.local/bin/echoes
echoes --help
```

The release output is one binary plus the plugin surface (`kimi.plugin.json`,
`SYSTEM.md`, `skills/`, `commands/`, `locales/`, `assets/`). There is no npm package
and no Node runtime.

## Pre-release checks

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --release
ECHOES_HOME=$(mktemp -d) target/release/echoes doctor --json
```

`doctor` must report `healthy: true`. The model download is optional for the checks:
without it every command still works, and search stays lexical.

## Plugin manifest

`kimi.plugin.json` points the MCP server at `echoes mcp` and every hook at
`echoes hook <event> --host kimi`. Keep the five hooks in order:
SessionStart, UserPromptSubmit, Stop, PreCompact, SessionEnd.
