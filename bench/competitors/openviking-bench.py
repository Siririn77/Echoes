#!/usr/bin/env python3
"""OpenViking retrieval benchmark on the Echoes synthetic corpus.

Requires a running OpenViking server and the openviking-sdk package:
    OPENVIKING_URL=http://127.0.0.1:1933 \
    OPENVIKING_KEY=<user-key> \
    OPENVIKING_BASE=viking://user/bench-admin/memories/bench \
    python bench/competitors/openviking-bench.py --write
"""

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import time

import openviking_sdk as ov

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
RESULTS = REPO / "bench" / "results"


def load_corpus():
    output = subprocess.check_output(
        ["node", str(REPO / "bench" / "scenarios-dump.mjs")],
        cwd=REPO,
        text=True,
    )
    return json.loads(output)


def sanitize(key):
    return re.sub(r"[^a-zA-Z0-9._-]+", "-", key)


def percentile(values, ratio):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * ratio))]


def round3(value):
    return None if value is None else round(value, 3)


def recall_at(ranked, expected, k):
    if not expected:
        return None
    top = set(ranked[:k])
    return sum(1 for key in expected if key in top) / len(expected)


def mrr(ranked, expected):
    wanted = set(expected)
    for index, key in enumerate(ranked):
        if key in wanted:
            return 1 / (index + 1)
    return 0


def precision_at(ranked, expected, k):
    if not expected:
        return None
    top = ranked[:k]
    if not top:
        return 0
    wanted = set(expected)
    return sum(1 for key in top if key in wanted) / min(k, len(top))


def group_of(key):
    return re.sub(r":duplicate-[ab]$", ":duplicate", key)


def summarize(rows):
    queries = len(rows)
    if queries == 0:
        return {}
    duplicate_queries = sum(1 for row in rows if row["duplicatePairs"] > 0)
    stale_rows = [row for row in rows if row["staleExpected"]]
    return {
        "queries": queries,
        "recallAt1": round3(sum(row["recallAt1"] for row in rows) / queries),
        "recallAt5": round3(sum(row["recallAt5"] for row in rows) / queries),
        "mrr": round3(sum(row["mrr"] for row in rows) / queries),
        "precisionAt5": round3(sum(row["precisionAt5"] for row in rows) / queries),
        "duplicatePairs": sum(row["duplicatePairs"] for row in rows),
        "duplicateRate": round3(duplicate_queries / queries),
        "staleHits": sum(1 for row in stale_rows if row["staleHit"]),
        "staleRate": round3(sum(1 for row in stale_rows if row["staleHit"]) / len(stale_rows)) if stale_rows else None,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=os.environ.get("OPENVIKING_URL", "http://127.0.0.1:1933"))
    parser.add_argument("--key", default=os.environ.get("OPENVIKING_KEY", ""))
    parser.add_argument("--base", default=os.environ.get("OPENVIKING_BASE", "viking://user/bench-admin/memories/bench"))
    parser.add_argument("--limit", type=int, default=5)
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    corpus = load_corpus()
    client = ov.SyncHTTPClient(url=args.url, api_key=args.key, timeout=180)
    client.initialize()

    try:
        try:
            client.rm(args.base, recursive=True)
        except Exception:
            pass
        try:
            client.mkdir(args.base)
        except Exception:
            pass

        key_by_name = {}
        seed_started = time.perf_counter()
        for entry in corpus["memories"]:
            name = sanitize(entry["key"])
            key_by_name[name] = entry["key"]
            client.write(
                f"{args.base}/{name}.md",
                f"{entry['title']}\n{entry['body']}",
                mode="replace",
                wait=False,
            )
        seed_seconds = time.perf_counter() - seed_started
        processing = client.wait_processed(timeout=900)

        rows = []
        latencies = []
        chars = 0
        for query in corpus["queries"]:
            started = time.perf_counter()
            response = client.find(query["text"], target_uri=args.base, limit=args.limit)
            latencies.append((time.perf_counter() - started) * 1000)
            ranked = []
            for item in response.get("memories", []):
                name = pathlib.PurePosixPath(item.get("uri", "")).name
                if not name or name.startswith("."):
                    continue
                base_name = name[:-3] if name.endswith(".md") else name
                key = key_by_name.get(base_name)
                if not key or key in ranked:
                    continue
                ranked.append(key)
                chars += len(item.get("abstract") or "")
            expected = query["expected"]
            group_key = group_of(expected[0]) if query["category"] == "duplicate" and expected else None
            duplicate_pairs = 0
            if group_key:
                duplicate_pairs = max(0, sum(1 for key in ranked if group_of(key) == group_key) - 1)
            rows.append(
                {
                    "category": query["category"],
                    "ranked": ranked,
                    "recallAt1": recall_at(ranked, expected, 1),
                    "recallAt5": recall_at(ranked, expected, 5),
                    "mrr": mrr(ranked, expected),
                    "precisionAt5": precision_at(ranked, expected, 5),
                    "duplicatePairs": duplicate_pairs,
                    "staleExpected": bool(query.get("stale")),
                    "staleHit": bool(query.get("stale") and any(key in query["stale"] for key in ranked)),
                }
            )

        by_category = {}
        for category in sorted({row["category"] for row in rows}):
            by_category[category] = summarize([row for row in rows if row["category"] == category])

        errors = processing.get("Embedding", {}) if isinstance(processing, dict) else {}
        report = {
            "system": "openviking",
            "mode": "semantic find, memory files",
            "server": args.url,
            "base": args.base,
            "corpus": {"memories": len(corpus["memories"]), "queries": len(corpus["queries"])},
            "seedMs": round(seed_seconds * 1000, 1),
            "embeddingErrors": errors.get("error_count"),
            "overall": summarize(rows),
            "byCategory": by_category,
            "latencyMs": {
                "mean": round(sum(latencies) / len(latencies), 1),
                "p95": round(percentile(latencies, 0.95), 1),
            },
            "averageResultChars": round(chars / max(len(rows), 1), 1),
        }
    finally:
        client.close()

    if args.write:
        RESULTS.mkdir(parents=True, exist_ok=True)
        (RESULTS / "openviking.json").write_text(json.dumps(report, indent=2) + "\n")
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        overall = report["overall"]
        print(
            f"openviking: recall@1 {overall['recallAt1']} recall@5 {overall['recallAt5']} "
            f"MRR {overall['mrr']} duplicate rate {overall['duplicateRate']} "
            f"stale {overall['staleRate']} latency {report['latencyMs']['mean']}ms"
        )


if __name__ == "__main__":
    sys.exit(main())
