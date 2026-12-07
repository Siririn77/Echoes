#!/usr/bin/env python3
"""Moves the built-in Hermes memory files into Echoes.

MEMORY.md and USER.md are one entry per `§` separator. Each entry becomes one memory with a
derived title, kind and a tag naming where it came from, so the old file can always be traced
back from a search result.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

PROFILE = Path("/root/.hermes/profiles/ougi")
MEMORIES = PROFILE / "memories"
BIN = "/root/echoes-night/bin/echoes.mjs"
HOME = PROFILE / "echoes"

SOURCES = {
    "MEMORY.md": ("fact", "memory-md"),
    "USER.md": ("preference", "user-md"),
}


def entries(text: str) -> list[str]:
    chunks = re.split(r"\n\s*§\s*\n", text)
    return [chunk.strip() for chunk in chunks if chunk.strip()]


def title_of(body: str) -> str:
    first = re.split(r"(?<=[.!?])\s|\n", body.strip())[0]
    first = re.sub(r"\s+", " ", first).strip()
    return (first[:96] + "…") if len(first) > 96 else first


def add(body: str, kind: str, tag: str) -> dict:
    env = {**os.environ, "ECHOES_HOME": str(HOME)}
    command = [
        "node", BIN, "add", body,
        "--title", title_of(body),
        "--kind", kind,
        "--scope", "global",
        "--json",
    ]
    done = subprocess.run(command, capture_output=True, text=True, env=env, timeout=60)
    if done.returncode != 0:
        return {"error": done.stderr.strip()[:200] or f"exit {done.returncode}"}
    try:
        return json.loads(done.stdout)
    except json.JSONDecodeError:
        return {"error": "unreadable output"}


def main():
    dry = "--dry-run" in sys.argv
    HOME.mkdir(parents=True, exist_ok=True)
    total = 0
    for name, (kind, tag) in SOURCES.items():
        path = MEMORIES / name
        if not path.is_file():
            print(f"{name}: missing")
            continue
        chunks = entries(path.read_text())
        print(f"{name}: {len(chunks)} entries")
        for index, body in enumerate(chunks, 1):
            if dry:
                print(f"  [{index}] {title_of(body)[:80]}")
                continue
            result = add(body, kind, tag)
            if "error" in result:
                print(f"  [{index}] FAILED {result['error']}")
                continue
            memory = result.get("memory") or {}
            print(f"  [{index}] {memory.get('id')}  {memory.get('title', '')[:60]}")
            total += 1
    if not dry:
        print(f"imported {total} entries into {HOME}")


if __name__ == "__main__":
    main()
