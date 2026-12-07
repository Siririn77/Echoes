#!/usr/bin/env python3
"""Builds assets/architecture.svg: the session loop as five readable steps.

The Mermaid block this replaces drew six arrows between four boxes and made the reader
trace them. A numbered column with one side card says the same thing in one pass.
"""

from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "architecture.svg"

W, H = 1200, 620
PANEL = "#0b1220"
CARD = "#121a29"
EDGE = "#243149"
INK = "#e6edf7"
MUTED = "#8b9ab0"
ACCENT = "#7ab7ff"
GOLD = "#d6b67a"

SANS = "ui-sans-serif, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace"

STEPS = [
    ("Session starts", "the host calls the SessionStart hook"),
    ("Context goes in", "a few facts, about a kilobyte — not a transcript"),
    ("The agent works", "memory(search) for more; add or update when it learns"),
    ("Session ends", "the Stop hook asks for an outcome or a lesson"),
    ("Next session", "same hook, and the notebook is one entry wiser"),
]

STORE_LINES = [
    ("SQLite file by default", "no server, no daemon"),
    ("libSQL or Turso", "the same file, shared"),
    ("Postgres, MySQL, MariaDB", "if you already run one"),
]


def step(index, title, subtitle):
    y = 118 + index * 92
    parts = [
        f'<circle cx="86" cy="{y + 26}" r="19" fill="none" stroke="{ACCENT}" stroke-width="1.4" opacity="0.75"/>',
        f'<text x="86" y="{y + 32}" text-anchor="middle" font-family="{MONO}" font-size="15" fill="{ACCENT}">{index + 1}</text>',
        f'<text x="128" y="{y + 18}" font-family="{SANS}" font-size="18" font-weight="600" fill="{INK}">{escape(title)}</text>',
        f'<text x="128" y="{y + 42}" font-family="{SANS}" font-size="13.5" fill="{MUTED}">{escape(subtitle)}</text>',
    ]
    return "\n  ".join(parts)


def main():
    steps = "\n  ".join(step(i, t, s) for i, (t, s) in enumerate(STEPS))

    store = []
    for i, (name, note) in enumerate(STORE_LINES):
        y = 214 + i * 74
        store.append(
            f'<circle cx="762" cy="{y - 5}" r="3.2" fill="{GOLD}"/>'
            f'<text x="780" y="{y}" font-family="{SANS}" font-size="15" font-weight="600" fill="{INK}">{escape(name)}</text>'
            f'<text x="780" y="{y + 22}" font-family="{SANS}" font-size="12.5" fill="{MUTED}">{escape(note)}</text>'
        )
    store = "\n  ".join(store)

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" role="img" aria-label="How a session uses Echoes: the host calls a hook at the start, Echoes injects a small context block, the agent calls the memory tool while it works, the Stop hook records an outcome, and the next session starts from a smarter notebook.">
  <defs>
    <linearGradient id="panel" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0d1626"/>
      <stop offset="1" stop-color="#080e18"/>
    </linearGradient>
    <pattern id="dots" width="26" height="26" patternUnits="userSpaceOnUse">
      <circle cx="1.2" cy="1.2" r="1.2" fill="#1b2a41"/>
    </pattern>
  </defs>

  <rect width="{W}" height="{H}" rx="20" fill="url(#panel)"/>
  <rect width="{W}" height="{H}" rx="20" fill="url(#dots)" opacity="0.55"/>
  <rect x="0.75" y="0.75" width="{W - 1.5}" height="{H - 1.5}" rx="19.25" fill="none" stroke="{EDGE}"/>

  <text x="48" y="62" font-family="{SANS}" font-size="12.5" letter-spacing="2.6" fill="#64748b">A SESSION, END TO END</text>
  <text x="48" y="92" font-family="{SANS}" font-size="13" fill="{MUTED}">No background model, no daemon: three hooks and one tool call.</text>

  <line x1="86" y1="126" x2="86" y2="528" stroke="{ACCENT}" stroke-width="1.2" opacity="0.28"/>

  {steps}

  <rect x="700" y="150" width="452" height="292" rx="16" fill="{CARD}" stroke="{EDGE}"/>
  <text x="732" y="188" font-family="{SANS}" font-size="12.5" letter-spacing="2.2" fill="#64748b">MEMORY STORE</text>
  {store}
  <line x1="732" y1="410" x2="1120" y2="410" stroke="{EDGE}"/>
  <text x="732" y="432" font-family="{SANS}" font-size="12.5" fill="{MUTED}">one file, or one connection string</text>

  <path d="M604 200 C 650 200, 668 200, 698 208" fill="none" stroke="{EDGE}" stroke-width="1.6" stroke-dasharray="5 5"/>
  <text x="612" y="190" font-family="{SANS}" font-size="11.5" fill="#6d7e96">read</text>
  <path d="M604 292 C 650 292, 668 268, 698 254" fill="none" stroke="{EDGE}" stroke-width="1.6" stroke-dasharray="5 5"/>
  <text x="612" y="312" font-family="{SANS}" font-size="11.5" fill="#6d7e96">write</text>

  <text x="48" y="586" font-family="{SANS}" font-size="12.5" fill="#5b6a80">Injection is a few facts, never the transcript — that is why the block stays small.</text>
</svg>
'''
    OUT.write_text(svg)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
