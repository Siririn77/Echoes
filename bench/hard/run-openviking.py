#!/usr/bin/env python3
"""OpenViking raw retrieval run for the hard corpus.

Writes bench/results/hard-openviking-seed-<seed>.raw.json with ranked keys per
query. Metrics are computed by bench/hard/summarize.mjs so every system uses
the same definitions.
"""

import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import time
import urllib.request

import openviking_sdk as ov

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
RESULTS = REPO / "bench" / "results"


def preflight_embeddings() -> dict:
    base = os.environ.get("BENCH_EMBED_BASE", "http://127.0.0.1:18081/v1").rstrip("/")
    model = os.environ.get("BENCH_EMBED_MODEL", "fast-multilingual-e5-large")
    health_url = base[:-3] + "/health" if base.endswith("/v1") else base + "/health"
    try:
        with urllib.request.urlopen(health_url, timeout=15) as response:
            health = json.loads(response.read().decode())
    except Exception as error:
        raise SystemExit(f"preflight: embedding server is unreachable at {base}: {error}")
    if not health.get("ok"):
        raise SystemExit(f"preflight: embedding health is not ok: {health}")
    payload = json.dumps({"model": model, "input": "echoes hard benchmark preflight"}).encode()
    request = urllib.request.Request(
        f"{base}/embeddings",
        data=payload,
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            body = json.loads(response.read().decode())
    except Exception as error:
        raise SystemExit(f"preflight: embedding request failed: {error}")
    vector = (body.get("data") or [{}])[0].get("embedding")
    if not isinstance(vector, list) or len(vector) != 1024:
        raise SystemExit(f"preflight: expected 1024-dim vector, got {len(vector) if isinstance(vector, list) else 'none'}")
    print(f"[preflight] health ok, model {model}, dim {len(vector)}")
    return {"model": model, "dim": len(vector)}


def sanitize(key: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "-", key)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--url", default=os.environ.get("OPENVIKING_URL", "http://127.0.0.1:1933"))
    parser.add_argument("--key", default=os.environ.get("OPENVIKING_KEY", ""))
    parser.add_argument("--user", default=os.environ.get("OPENVIKING_USER", "bench-admin"))
    parser.add_argument("--limit", type=int, default=5)
    args = parser.parse_args()
    preflight = preflight_embeddings()

    corpus = json.loads(
        subprocess.check_output(["node", str(HERE / "dump.mjs"), str(args.seed)], cwd=REPO, text=True)
    )
    base_global = f"viking://user/{args.user}/memories/hard-global"
    base_project = f"viking://user/{args.user}/memories/hard-project"
    bases = [base_global, base_project]
    client = ov.SyncHTTPClient(url=args.url, api_key=args.key, timeout=300)
    client.initialize()

    try:
        for base in bases:
            try:
                client.rm(base, recursive=True)
            except Exception:
                pass
            try:
                client.mkdir(base)
            except Exception:
                pass

        key_by_name = {}
        baseline = client.wait_processed(timeout=120)
        baseline_errors = (baseline.get("Embedding") or {}).get("error_count") or 0
        seed_started = time.perf_counter()
        for entry in corpus["memories"]:
            name = sanitize(entry["key"])
            key_by_name[name] = entry["key"]
            base = base_project if entry.get("scope") == "project" else base_global
            client.write(f"{base}/{name}.md", f"{entry['title']}\n{entry['body']}", mode="replace", wait=False)
        seed_seconds = time.perf_counter() - seed_started
        processing = client.wait_processed(timeout=1800)
        error_count = (processing.get("Embedding") or {}).get("error_count") or 0
        errors_during_seed = error_count - baseline_errors
        indexed = len(client.ls(base_global)) + len(client.ls(base_project))
        expected = len(corpus["memories"])
        if indexed != expected:
            raise SystemExit(f"openviking indexed {indexed} of {expected} memory files")
        if errors_during_seed != 0:
            raise SystemExit(f"openviking reported {errors_during_seed} embedding errors while seeding the corpus")

        results = {}
        latencies = []
        for query in corpus["queries"]:
            started = time.perf_counter()
            response = client.find(query["text"], target_uri=bases, limit=args.limit)
            latencies.append((time.perf_counter() - started) * 1000)
            keys = []
            chars = 0
            for item in response.get("memories", []):
                name = pathlib.PurePosixPath(item.get("uri", "")).name
                if not name or name.startswith("."):
                    continue
                stem = name[:-3] if name.endswith(".md") else name
                key = key_by_name.get(stem)
                if not key or key in keys:
                    continue
                keys.append(key)
                chars += len(item.get("abstract") or "")
            results[query["id"]] = {"keys": keys, "chars": chars}

        payload = {
            "system": "openviking",
            "mode": "semantic find, memory files",
            "seed": args.seed,
            "server": args.url,
            "indexedFiles": indexed,
            "seedMs": round(seed_seconds * 1000, 1),
            "embeddingErrors": error_count,
            "embeddingErrorsBefore": baseline_errors,
            "embeddingErrorsDuringSeed": errors_during_seed,
            "embedding": {
                "model": preflight["model"],
                "dim": preflight["dim"],
                "semanticActive": True,
                "storedMemories": indexed,
                "coverage": round(indexed / expected, 4),
            },
            "latenciesMs": [round(value, 1) for value in latencies],
            "results": results,
            "corpusSha256": hashlib.sha256(json.dumps(corpus, sort_keys=True).encode()).hexdigest(),
        }
    finally:
        client.close()

    RESULTS.mkdir(parents=True, exist_ok=True)
    out = RESULTS / f"hard-openviking-seed-{args.seed}.raw.json"
    out.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"openviking seed {args.seed}: indexed {payload['indexedFiles']} files, queries {len(results)}, seed {payload['seedMs']}ms, embedding errors during seed {payload['embeddingErrorsDuringSeed']} (server total {payload['embeddingErrors']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
