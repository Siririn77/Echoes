#!/usr/bin/env bash
# Project-local Rust toolchain. Source this file from the repository root.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export RUSTUP_HOME="$ROOT/.tooling/rustup"
export CARGO_HOME="$ROOT/.tooling/cargo"
export PATH="$CARGO_HOME/bin:$PATH"
