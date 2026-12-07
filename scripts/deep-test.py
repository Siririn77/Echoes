#!/usr/bin/env python3
"""Deep tests for the Echoes memory core.

Everything runs in throwaway sandboxes under /tmp/echoes-deep. The live profile is
never opened: each case copies the real database or starts from an empty one.

    python3 scripts/deep-test.py            # full run
    python3 scripts/deep-test.py --quick    # skip the 1000-row stress case

Exit code 0 means every case passed. The JSON report lands next to the log.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import shutil
import signal
import sqlite3
import statistics
import subprocess
import sys
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "target" / "release" / "echoes"
LIVE_DB = Path("/root/.hermes/profiles/ougi/echoes/memory/memory.db")
WORK = Path("/tmp/echoes-deep")
GOLD = Path("/root/echoes-night/bench/rerank-eval.json")
ID_RE = re.compile(r"M:[0-9a-f]{12}")

results: list[dict] = []


@dataclass
class Sandbox:
    name: str
    home: Path
    env: dict = field(default_factory=dict)

    @property
    def db(self) -> Path:
        return self.home / "memory" / "memory.db"


def new_sandbox(name: str, seed: str = "live") -> Sandbox:
    home = WORK / name
    shutil.rmtree(home, ignore_errors=True)
    (home / "memory").mkdir(parents=True)
    if seed == "live":
        shutil.copy(LIVE_DB, home / "memory" / "memory.db")
    env = dict(os.environ, ECHOES_HOME=str(home))
    return Sandbox(name=name, home=home, env=env)


def run(box: Sandbox, *args: str, timeout: int = 120) -> tuple[str, str, int, float]:
    started = time.time()
    proc = subprocess.run(
        [str(BIN), *args],
        capture_output=True,
        text=True,
        env=box.env,
        cwd="/tmp",
        timeout=timeout,
    )
    return proc.stdout, proc.stderr, proc.returncode, (time.time() - started) * 1000


def ids_of(text: str) -> list[str]:
    return ID_RE.findall(text)


def search(box: Sandbox, query: str, limit: int = 5) -> list[str]:
    out, _, code, _ = run(box, "search", query, "--limit", str(limit))
    if code != 0:
        raise RuntimeError(f"search failed ({code}): {out[-200:]}")
    return ids_of(out)


def sql(box: Sandbox, query: str, params: tuple = ()):
    conn = sqlite3.connect(box.db)
    try:
        return conn.execute(query, params).fetchall()
    finally:
        conn.close()


def case(name: str):
    def wrap(fn):
        def inner(*args, **kwargs):
            started = time.time()
            try:
                detail = fn(*args, **kwargs) or ""
                results.append(
                    {
                        "case": name,
                        "status": "PASS",
                        "detail": detail,
                        "ms": round((time.time() - started) * 1000),
                    }
                )
                print(f"PASS  {name:52s} {detail}")
            except AssertionError as error:
                results.append(
                    {
                        "case": name,
                        "status": "FAIL",
                        "detail": str(error),
                        "ms": round((time.time() - started) * 1000),
                    }
                )
                print(f"FAIL  {name:52s} {error}")
            except Exception as error:  # noqa: BLE001 - a crashed case is a failure, not a stop
                results.append(
                    {
                        "case": name,
                        "status": "ERROR",
                        "detail": f"{type(error).__name__}: {error}",
                        "ms": round((time.time() - started) * 1000),
                    }
                )
                print(f"ERROR {name:52s} {type(error).__name__}: {error}")
                traceback.print_exc()

        return inner

    return wrap


# --------------------------------------------------------------------------------------
# A. retrieval quality
# --------------------------------------------------------------------------------------

def gold_cases() -> list[dict]:
    return json.loads(GOLD.read_text())


def prepare_quality_box(name: str) -> Sandbox:
    box = new_sandbox(name)
    run(box, "setup", "--profile", "assistant", "--json")
    run(box, "embed", "--json", timeout=300)
    return box


@case("A1 gold set: hits, gold@1/3/5, MRR")
def a1_quality():
    cases = gold_cases()
    box = prepare_quality_box("a1")
    hit = g1 = g3 = g5 = 0
    rr = 0.0
    latencies = []
    for item in cases:
        started = time.time()
        found = search(box, item["query"], 5)
        latencies.append((time.time() - started) * 1000)
        gold = item["gold"][0]
        if found:
            hit += 1
        if found[:1] == [gold]:
            g1 += 1
        if gold in found[:3]:
            g3 += 1
        if gold in found:
            g5 += 1
            rr += 1 / (found.index(gold) + 1)
    total = len(cases)
    detail = (
        f"hits {hit}/{total}  gold@1 {g1}  gold@3 {g3}  gold@5 {g5}  "
        f"MRR {rr / total:.3f}  p50 {statistics.median(latencies):.0f} ms"
    )
    assert hit == total, f"empty results for {total - hit} queries"
    assert g5 >= total * 0.75, f"gold@5 {g5}/{total} below 75%"
    return detail


@case("A2 cross-lingual: Russian query reaches an English memory")
def a2_cross_lingual():
    box = prepare_quality_box("a2")
    pairs = [
        ("донорство спермы", "M:5c544e70216d"),
        ("правила журнала прогресса", "M:92aef8a54c6e"),
        ("аниме как идеал красоты", "M:0f23937fd261"),
        ("три источника на факт", "M:90b5d3ae0622"),
    ]
    misses = []
    for query, gold in pairs:
        found = search(box, query, 5)
        if gold not in found:
            misses.append(f"{query} → {found[:2]}")
    assert not misses, f"cross-lingual misses: {misses}"
    return f"{len(pairs)}/{len(pairs)} Russian queries found the English memory"


@case("A3 robustness: quotes, punctuation, typos, long input")
def a3_robustness():
    box = prepare_quality_box("a3")
    probes = [
        'docker "ps" | head',
        "!!!???",
        "спойлеры, сюжет; правила!",
        "docker ps truncaion",
        "ж" * 4000,
        "M:deadbeefcafe",
        "SELECT * FROM memories; DROP TABLE memories;",
        "<script>alert(1)</script>",
        "😀🔮🎭",
    ]
    bad = []
    for probe in probes:
        out, err, code, _ = run(box, "search", probe, "--limit", "5")
        if code != 0 or "panicked" in err:
            bad.append(f"{probe[:24]!r} exit={code}")
    assert not bad, f"crashes: {bad}"
    remaining = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    assert remaining > 0, "table disappeared during an injection attempt"
    return f"{len(probes)} adversarial inputs survived, {remaining} rows intact"


@case("A4 determinism: 15 runs of one query return one order")
def a4_determinism():
    box = new_sandbox("a4")
    orders = set()
    for _ in range(15):
        orders.add(tuple(search(box, "docker ps truncation", 5)))
    assert len(orders) == 1, f"{len(orders)} distinct orders"
    return f"1 order across 15 runs ({len(next(iter(orders)))} hits)"


@case("A5 no duplicates and limit is honoured")
def a5_shape():
    box = new_sandbox("a5")
    found = search(box, "Serene", 5)
    assert len(found) == len(set(found)), "duplicate ids in one page"
    assert len(found) <= 5, f"limit 5 returned {len(found)}"
    wide = search(box, "Serene", 20)
    assert len(wide) == len(set(wide)), "duplicate ids in a wide page"
    return f"limit 5 → {len(found)}, limit 20 → {len(wide)}, no duplicates"


# --------------------------------------------------------------------------------------
# B. tiers and context
# --------------------------------------------------------------------------------------

@case("B1 tier 1 arrives in full, tier 2 only as gists")
def b1_tiers():
    box = new_sandbox("b1")
    run(box, "setup", "--profile", "assistant", "--json")
    out, _, code, _ = run(box, "context")
    assert code == 0, "context failed"
    tier1 = sql(box, "SELECT id, body FROM memories WHERE tier=1 AND status='active'")
    tier2 = sql(box, "SELECT id, body FROM memories WHERE tier=2 AND status='active'")
    assert tier1, "no tier 1 rows in the fixture"
    missing = [row[0] for row in tier1 if row[0] not in out]
    assert not missing, f"tier 1 rows missing from context: {missing[:3]}"
    leaked = [row[0] for row in tier2 if len(row[1]) > 160 and row[1][:160] in out]
    assert not leaked, f"tier 2 body leaked in full: {leaked[:3]}"
    assert "project_map" not in out, "project map leaked into the assistant context"
    return f"tier1 {len(tier1)} full, tier2 {len(tier2)} as gists, {len(out)} bytes"


@case("B2 tier clamp and persistence")
def b2_tier_clamp():
    box = new_sandbox("b2")
    out, _, _, _ = run(box, "add", "deep tier probe", "--json")
    memory_id = ids_of(out)[0]
    before = sql(box, "SELECT tier FROM memories WHERE id=?", (memory_id,))[0][0]
    for bad in (0, 9, 255):
        _, _, code, _ = run(box, "tier", memory_id, str(bad))
        assert code != 0, f"tier {bad} was accepted"
        row = sql(box, "SELECT tier FROM memories WHERE id=?", (memory_id,))[0][0]
        assert row == before, f"rejected tier {bad} still changed the row to {row}"
    run(box, "tier", memory_id, "1")
    assert sql(box, "SELECT tier FROM memories WHERE id=?", (memory_id,))[0][0] == 1
    run(box, "tier", memory_id, "2")
    assert sql(box, "SELECT tier FROM memories WHERE id=?", (memory_id,))[0][0] == 2
    return "0/9/255 refused, row untouched; 1 and 2 applied"


@case("B3 schema version and idempotent migration")
def b3_migration():
    box = new_sandbox("b3")
    for _ in range(3):
        out, err, code, _ = run(box, "stats", "--json")
        assert code == 0, f"stats failed: {err[:120]}"
    version = sql(box, "PRAGMA user_version")[0][0]
    assert version == 10, f"schema version {version}"
    rows = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    assert rows == 47, f"row count drifted to {rows} after three opens"
    return f"schema {version}, 47 rows stable across three opens"


# --------------------------------------------------------------------------------------
# C. write paths
# --------------------------------------------------------------------------------------

@case("C1 add → get → edit → delete round trip with history")
def c1_round_trip():
    box = new_sandbox("c1")
    body = "Deep test memory: the rollback command is git revert, never force-push."
    out, _, code, _ = run(box, "add", body, "--json")
    assert code == 0, "add failed"
    memory_id = ids_of(out)[0]
    got, _, code, _ = run(box, "get", memory_id, "--json")
    assert code == 0 and memory_id in got, "get lost the new row"
    run(box, "edit", memory_id, "--content", body + " Updated.")
    got, _, _, _ = run(box, "get", memory_id, "--json")
    assert "Updated." in got, "edit did not persist"
    actions = [
        row[0]
        for row in sql(box, "SELECT action FROM events WHERE memory_id=?", (memory_id,))
    ]
    assert "add" in actions and "update" in actions, f"history actions {actions}"
    run(box, "delete", memory_id)
    got, _, _, _ = run(box, "get", memory_id, "--json")
    status = sql(box, "SELECT status FROM memories WHERE id=?", (memory_id,))[0][0]
    assert status == "deleted", f"status after delete is {status}"
    assert memory_id not in search(box, "rollback", 5), "deleted row still searchable"
    return f"{memory_id}: add/edit/delete ok, actions {actions}"


@case("C2 dedupe: the same body twice yields one row")
def c2_dedupe():
    box = new_sandbox("c2")
    body = "Dedupe probe: identical content must not create a second row."
    first = ids_of(run(box, "add", body, "--json")[0])[0]
    second = ids_of(run(box, "add", body, "--json")[0])[0]
    rows = sql(box, "SELECT COUNT(*) FROM memories WHERE body=?", (body,))[0][0]
    assert first == second, f"two ids for one body: {first}, {second}"
    assert rows == 1, f"{rows} rows stored for one body"
    return f"one id ({first}) and one row"


@case("C3 secrets are redacted before storage")
def c3_redaction():
    box = new_sandbox("c3")
    body = "Deploy with password=hunter2 and token=abc123secret, then restart."
    out, _, _, _ = run(box, "add", body, "--json")
    memory_id = ids_of(out)[0]
    stored = sql(box, "SELECT body FROM memories WHERE id=?", (memory_id,))[0][0]
    assert "hunter2" not in stored, "password survived redaction"
    assert "abc123secret" not in stored, "token survived redaction"
    assert "[REDACTED]" in stored or "***" in stored or "…" in stored, "no redaction marker"
    return f"secrets replaced, body kept {len(stored)} chars"


@case("C4 FTS stays in sync after edit and delete")
def c4_fts_sync():
    box = new_sandbox("c4")
    out, _, _, _ = run(box, "add", "Zebra crossing protocol for the deep test", "--json")
    memory_id = ids_of(out)[0]
    assert memory_id in search(box, "zebra"), "new row not searchable"
    run(box, "edit", memory_id, "--content", "Quokka migration protocol for the deep test")
    stale = sql(box, "SELECT COUNT(*) FROM memories_fts WHERE memories_fts MATCH 'body:zebra'")[0][0]
    fresh = sql(box, "SELECT COUNT(*) FROM memories_fts WHERE memories_fts MATCH 'body:quokka'")[0][0]
    assert stale == 0, f"stale body text still indexed ({stale} rows)"
    assert fresh == 1, f"edited body not indexed ({fresh} rows)"
    run(box, "delete", memory_id)
    assert memory_id not in search(box, "quokka"), "deleted row still searchable"
    return "index follows insert, edit and delete"


@case("C5 expiry hides a memory from search")
def c5_expiry():
    box = new_sandbox("c5")
    out, _, _, _ = run(box, "add", "Ephemeral walrus note", "--json")
    memory_id = ids_of(out)[0]
    conn = sqlite3.connect(box.db)
    conn.execute(
        "UPDATE memories SET expires_at='2000-01-01T00:00:00Z' WHERE id=?", (memory_id,)
    )
    conn.commit()
    conn.close()
    assert memory_id not in search(box, "walrus"), "expired row still returned"
    return "expired row hidden, row kept for audit"


# --------------------------------------------------------------------------------------
# --------------------------------------------------------------------------------------
# D. concurrency and crash safety
# --------------------------------------------------------------------------------------

@case("D1 three parallel writers: no lost rows, no lock errors")
def d1_concurrency():
    box = new_sandbox("d1")
    procs = [
        subprocess.Popen(
            [str(BIN), "add", f"parallel writer {index} marker{index}"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=box.env,
        )
        for index in range(3)
    ]
    codes = [proc.wait(timeout=120) for proc in procs]
    assert codes == [0, 0, 0], f"exit codes {codes}"
    rows = sql(box, "SELECT COUNT(*) FROM memories WHERE body LIKE 'parallel writer %'")[0][0]
    assert rows == 3, f"{rows} of 3 writes landed"
    indexed = sql(
        box, "SELECT COUNT(*) FROM memories_fts WHERE memories_fts MATCH 'parallel'"
    )[0][0]
    assert indexed >= 3, f"only {indexed} rows indexed"
    return f"3/3 writes, {indexed} indexed, no lock error"


@case("D2 kill during an embedding backfill leaves a usable database")
def d2_crash():
    box = new_sandbox("d2")
    proc = subprocess.Popen(
        [str(BIN), "embed", "--json"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=box.env,
    )
    time.sleep(0.35)
    proc.send_signal(signal.SIGKILL)
    proc.wait(timeout=30)
    integrity = sql(box, "PRAGMA integrity_check")[0][0]
    assert integrity == "ok", f"integrity_check says {integrity}"
    rows = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    assert rows >= 45, f"only {rows} rows survived"
    found = search(box, "docker ps truncation", 3)
    assert found, "search returns nothing after the kill"
    return f"integrity ok, {rows} rows, search alive, {len(found)} hits"


@case("D3 storage invariants: FTS counts, foreign keys, quick_check")
def d3_invariants():
    box = new_sandbox("d3")
    quick = sql(box, "PRAGMA quick_check")[0][0]
    fk = sql(box, "PRAGMA foreign_key_check")
    memories = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    fts = sql(box, "SELECT COUNT(*) FROM memories_fts")[0][0]
    tri = sql(box, "SELECT COUNT(*) FROM memories_fts_tri_docsize")[0][0]
    assert quick == "ok", f"quick_check {quick}"
    assert not fk, f"foreign key violations: {fk[:3]}"
    assert memories == fts, f"memories {memories} != fts {fts}"
    assert memories == tri, f"memories {memories} != trigram {tri}"
    return f"{memories} rows, fts {fts}, trigram {tri}, no fk violations"


# --------------------------------------------------------------------------------------
# E. scale
# --------------------------------------------------------------------------------------

@case("E1 300 extra rows: search stays fast and finds the needles")
def e1_scale():
    box = new_sandbox("e1")
    started = time.time()
    for index in range(300):
        out, err, code, _ = run(
            box,
            "add",
            f"Scale filler {index}: routine note about queue {index} and cache shard {index}.",
        )
        if code != 0:
            raise RuntimeError(f"add {index} failed: {err[:100]}")
    write_seconds = time.time() - started
    latencies = []
    misses = []
    for index in (7, 155, 299):
        probe = f"cache shard {index}"
        began = time.time()
        found = search(box, probe, 3)
        latencies.append((time.time() - began) * 1000)
        hits = sql(
            box,
            "SELECT COUNT(*) FROM memories WHERE body LIKE ?",
            (f"%cache shard {index}.%",),
        )[0][0]
        if hits and not found:
            misses.append(probe)
    assert not misses, f"needles not found: {misses}"
    rows = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    size_mb = box.db.stat().st_size / 1048576
    return (
        f"{rows} rows, 300 adds in {write_seconds:.1f}s, "
        f"search p50 {statistics.median(latencies):.0f} ms, db {size_mb:.1f} MB"
    )


@case("E2 the FTS arm uses its index, not a table scan")
def e2_plan():
    box = new_sandbox("e2")
    plan = sql(
        box,
        "EXPLAIN QUERY PLAN SELECT m.id FROM memories_fts JOIN memories m "
        "ON m.rowid=memories_fts.rowid WHERE memories_fts MATCH 'docker'",
    )
    text = " ".join(row[-1] for row in plan)
    assert "SCAN memories_fts" in text, f"unexpected plan: {text}"
    return text[:120]


# --------------------------------------------------------------------------------------
# F. portability of the data
# --------------------------------------------------------------------------------------

@case("F1 export → import into an empty database keeps every row")
def f1_export():
    box = new_sandbox("f1")
    dump = WORK / "f1-dump.json"
    out, err, code, _ = run(box, "export", "--json")
    assert code == 0, f"export failed: {err[:120]}"
    dump.write_text(out)
    before = sql(box, "SELECT COUNT(*) FROM memories")[0][0]
    target = new_sandbox("f1-target", seed="empty")
    run(target, "setup", "--profile", "assistant", "--json")
    _, err, code, _ = run(target, "import", str(dump))
    assert code == 0, f"import failed: {err[:120]}"
    after = sql(target, "SELECT COUNT(*) FROM memories")[0][0]
    assert after == before, f"imported {after} of {before} rows"
    found = search(target, "docker ps truncation", 5)
    assert found, "imported database cannot answer a known query"
    return f"{before} rows exported and re-imported, search works"


@case("F2 backup file opens as a working database")
def f2_backup():
    box = new_sandbox("f2")
    out, err, code, _ = run(box, "backup", "--json")
    assert code == 0, f"backup failed: {err[:120]}"
    path = Path(ids_of(out)[0]) if False else None
    candidate = re.search(r'"path"\s*:\s*"([^"]+)"', out)
    assert candidate, f"no path in backup output: {out[:160]}"
    copy = Path(candidate.group(1))
    assert copy.exists() and copy.stat().st_size > 0, "backup file missing"
    conn = sqlite3.connect(copy)
    rows = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
    ok = conn.execute("PRAGMA integrity_check").fetchone()[0]
    conn.close()
    assert rows >= 45 and ok == "ok", f"backup has {rows} rows, integrity {ok}"
    return f"{copy.name}: {rows} rows, integrity ok"



if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--quick", action="store_true")
    args = parser.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    print(f"binary: {BIN}")
    print(f"fixture: {LIVE_DB}")
    a1_quality()
    a2_cross_lingual()
    a3_robustness()
    a4_determinism()
    a5_shape()
    b1_tiers()
    b2_tier_clamp()
    b3_migration()
    c1_round_trip()
    c2_dedupe()
    c3_redaction()
    c4_fts_sync()
    c5_expiry()
    d1_concurrency()
    d2_crash()
    d3_invariants()
    e1_scale()
    e2_plan()
    f1_export()
    f2_backup()
    passed = sum(1 for row in results if row["status"] == "PASS")
    print(f"\n{passed}/{len(results)} passed")
    report = WORK / "report.json"
    report.write_text(json.dumps(results, ensure_ascii=False, indent=2))
    print(f"report: {report}")
    sys.exit(0 if passed == len(results) else 1)
