#!/usr/bin/env python3
import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
STORY = ROOT / "demo" / "story.json"
OUT_GIF = ROOT / "assets" / "demo.gif"
OUT_POSTER = ROOT / "assets" / "demo-poster.webp"
LOGO = ROOT / "assets" / "logo-64.png"

W, H = 960, 540
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
SERIF = "/usr/share/fonts/truetype/noto/NotoSerifDisplay-Bold.ttf"
SERIF_ITALIC = "/usr/share/fonts/truetype/noto/NotoSerifDisplay-Italic.ttf"
SANS = "/home/siririn/.local/share/fonts/GolosText.ttf"

BG = (5, 13, 22)
WINDOW = (9, 22, 33)
BORDER = (31, 59, 74)
CREAM = (240, 234, 222)
AQUA = (139, 227, 217)
MUTED = (142, 174, 174)
GOLD = (229, 192, 123)
DIM = (96, 126, 130)


def font(path, size):
    return ImageFont.truetype(path, size)


def wrap(text, limit):
    out = []
    line = ""
    for word in str(text).split(" "):
        candidate = f"{line} {word}".strip()
        if len(candidate) <= limit:
            line = candidate
        else:
            if line:
                out.append(line)
            while len(word) > limit:
                out.append(word[:limit])
                word = word[limit:]
            line = word
    if line:
        out.append(line)
    return out


def terminal_frame(lines, title="echoes — a memory that survives", cursor=True, glow=False):
    image = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(image)
    if glow:
        draw.ellipse([250, -180, 710, 260], fill=(10, 40, 48))
    draw.rounded_rectangle([24, 24, W - 24, H - 24], radius=18, fill=WINDOW, outline=BORDER, width=1)
    draw.rounded_rectangle([24, 24, W - 24, 68], radius=18, fill=(12, 29, 41))
    draw.rectangle([24, 54, W - 24, 68], fill=(12, 29, 41))
    for index, color in enumerate([(239, 111, 108), (244, 191, 94), (111, 209, 138)]):
        draw.ellipse([44 + index * 20, 40, 54 + index * 20, 50], fill=color)
    draw.text((W / 2, 46), title, font=font(SANS, 14), fill=DIM, anchor="mm")

    x = 52
    y = 92
    mono = font(MONO, 16)
    for line in lines:
        color = MUTED
        if line.startswith("$ "):
            color = CREAM
        elif line.startswith("❯"):
            color = AQUA
        elif line.startswith("[M:"):
            color = GOLD
        elif line.startswith("<") or line.startswith("</") or line.startswith("The ") or line.startswith("We "):
            color = CREAM if line.startswith("The ") or line.startswith("We ") else AQUA
        elif line.startswith("✓"):
            color = AQUA
        draw.text((x, y), line, font=mono, fill=color)
        y += 24
        if y > H - 58:
            break
    if cursor:
        draw.rectangle([x, y + 3, x + 9, y + 19], fill=AQUA)
    return image


def title_frame(title, subtitle, note, end=False):
    image = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(image)
    draw.ellipse([180, -220, 780, 300], fill=(9, 38, 46))
    draw.text((W / 2, 190 if not end else 200), title, font=font(SERIF, 62 if not end else 40), fill=CREAM, anchor="mm")
    draw.text((W / 2, 262 if not end else 268), subtitle, font=font(SANS, 20), fill=AQUA, anchor="mm")
    if note:
        draw.text((W / 2, 306 if not end else 314), note, font=font(SANS, 15), fill=MUTED, anchor="mm")
    if end:
        logo = Image.open(LOGO).convert("RGBA").resize((64, 64), Image.LANCZOS)
        image.paste(logo, (W // 2 - 32, 350), logo)
        draw.text((W / 2, 440), "MIT · SQLite · libSQL · PostgreSQL · MySQL · MariaDB", font=font(SANS, 14), fill=DIM, anchor="mm")
    return image


def build(story):
    frames = []
    durations = []

    first = story["steps"][0]
    frames.append(title_frame(first["title"], first["subtitle"], first["note"]))
    durations.append(2200)

    memory_poster = None
    for step in story["steps"][1:]:
        if step["kind"] == "command":
            command = f"$ {step['command']}"
            for cut in range(2, len(command) + 1, 2):
                frames.append(terminal_frame([command[:cut]], cursor=True))
                durations.append(90)
            shown = [command]
            for line in step["output"]:
                shown.append(f"  {line}")
                frames.append(terminal_frame(shown, cursor=False))
                durations.append(160)
            frames.append(terminal_frame(shown, cursor=True))
            durations.append(1200)
        elif step["kind"] == "memory":
            header = [f"❯ {step['title']}"]
            frames.append(terminal_frame(header, cursor=False))
            durations.append(500)
            for index in range(1, len(step["lines"]) + 1):
                visible = [header[0]] + step["lines"][:index]
                frames.append(terminal_frame(visible[-15:], cursor=False))
                durations.append(110)
            memory_poster = terminal_frame([header[0]] + step["lines"][-15:], cursor=False)
            frames.append(memory_poster)
            durations.append(2400)
        elif step["kind"] == "stats":
            lines = [f"✓ {line}" for line in step["lines"]]
            frames.append(terminal_frame(lines, cursor=False))
            durations.append(step.get("duration", 2.6) * 1000)
        elif step["kind"] == "end":
            frames.append(title_frame(step["title"], step["subtitle"], step["note"], end=True))
            durations.append(step.get("duration", 3.0) * 1000)

    return frames, durations, memory_poster


def main():
    story = json.loads(STORY.read_text())
    frames, durations, poster = build(story)
    OUT_GIF.parent.mkdir(parents=True, exist_ok=True)
    paletted = [frame.convert("P", palette=Image.ADAPTIVE, colors=128) for frame in frames]
    paletted[0].save(
        OUT_GIF,
        save_all=True,
        append_images=paletted[1:],
        duration=durations,
        loop=0,
        optimize=True,
        disposal=2,
    )
    if poster:
        poster.save(OUT_POSTER, "WEBP", quality=90, method=6)
    print(f"wrote {OUT_GIF} ({OUT_GIF.stat().st_size // 1024} KiB, {len(frames)} frames)")
    if poster:
        print(f"wrote {OUT_POSTER}")


if __name__ == "__main__":
    main()
