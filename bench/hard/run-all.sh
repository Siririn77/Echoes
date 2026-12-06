#!/usr/bin/env bash
# Full hard-benchmark run: 5 configurations x 3 seeds on one live embedding server.
# Stops on the first failure; nothing is skipped.
set -euo pipefail
cd "$(dirname "$0")/../.."

SEEDS=(1 2 3)
for seed in "${SEEDS[@]}"; do
  echo "=== seed ${seed}: echoes dedupe off"
  node bench/hard/run-echoes.mjs --seed "${seed}" --dedupe off 2>&1 | grep -v "ExperimentalWarning\|trace-warnings"
  echo "=== seed ${seed}: echoes dedupe on"
  node bench/hard/run-echoes.mjs --seed "${seed}" --dedupe on 2>&1 | grep -v "ExperimentalWarning\|trace-warnings"
  echo "=== seed ${seed}: mem0 vector-only"
  node bench/hard/run-mem0.mjs --seed "${seed}" --mode vector 2>&1 | grep -v "ExperimentalWarning\|trace-warnings\|punycode\|trace-deprecation\|\[INFO\]"
  echo "=== seed ${seed}: mem0 default search"
  node bench/hard/run-mem0.mjs --seed "${seed}" --mode hybrid 2>&1 | grep -v "ExperimentalWarning\|trace-warnings\|punycode\|trace-deprecation\|\[INFO\]"
  echo "=== seed ${seed}: openviking"
  OPENVIKING_URL="${OPENVIKING_URL:-http://127.0.0.1:1933}" OPENVIKING_KEY="${OPENVIKING_KEY:?OPENVIKING_KEY is required}" \
    /tmp/ov-bench/venv/bin/python bench/hard/run-openviking.py --seed "${seed}" 2>&1 | tail -3
done
echo "=== summarize"
node bench/hard/summarize.mjs > /tmp/hard-summary.md
echo "ALL DONE"
