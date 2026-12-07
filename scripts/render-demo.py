#!/usr/bin/env python3
"""Renders the README demo: a real transcript, filmed as a terminal.

Every line in scripts/demo-story.json was copied from an actual run of the CLI in an empty
home directory. The renderer adds only timing: character-by-character typing with uneven
rhythm, output that arrives a beat after the command, and a cursor that blinks while idle.
"""

import json
import random
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
STORY = ROOT / "scripts" / "demo-story.json"
OUT_GIF = ROOT / "assets" / "demo.gif"
OUT_POSTER = ROOT / "assets" / "demo-poster.webp"

W, H = 1000, 600
PAD = 44
RADIUS = 14
BAR = 40
LINE = 27
SIZE = 17
FPS = 18

MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
MONO_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"

BG_TOP = (18, 22, 28)
BG_BOTTOM = (2, 4, 8)
WINDOW = (22, 27, 34)
EDGE = (48, 54, 61)
BAR_BG = (33, 38, 45)
TEXT = (201, 209, 217)
DIM = (110, 118, 129)
PATH = (121, 192, 255)
PROMPT = (126, 231, 135)
ID = (210, 153, 34)
TAG = (125, 133, 144)
OK = (63, 185, 80)

COLORS = {"text": TEXT, "dim": DIM, "id": ID, "tag": TAG, "ok": OK, "line": TEXT}
RNG = random.Random(11)


def font(path, size):
    return ImageFont.truetype(path, size)


def background():
    """Фон — не плоская заливка: мягкое свечение сверху, как от настольных обоев."""
    image = Image.new("RGB", (W, H), BG_BOTTOM)
    glow = Image.new("RGB", (W, H), (0, 0, 0))
    draw = ImageDraw.Draw(glow)
    draw.ellipse([W * 0.10, -H * 0.55, W * 0.90, H * 0.80], fill=(26, 44, 62))
    draw.ellipse([-W * 0.20, H * 0.35, W * 0.55, H * 1.25], fill=(18, 22, 44))
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    image = Image.blend(image, glow, 0.85)

    draw = ImageDraw.Draw(image)
    for y in range(0, H, 2):
        t = y / H
        shade = int(18 * (1 - t))
        draw.line([(0, y), (W, y)], fill=(shade, shade, shade + 4))
    return image


BASE = background()


def render(items, typing, title, prompt, cursor):
    """Один кадр: обои, окно терминала, уже выполненные строки и печатаемая команда."""
    shadow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(shadow).rounded_rectangle(
        [PAD + 4, PAD + 12, W - PAD + 4, H - PAD + 12], radius=RADIUS, fill=110
    )
    image = BASE.copy()
    image.paste(Image.new("RGB", (W, H), (0, 0, 0)), (0, 0), shadow.filter(ImageFilter.GaussianBlur(16)))
    draw = ImageDraw.Draw(image)

    draw.rounded_rectangle([PAD, PAD, W - PAD, H - PAD], radius=RADIUS, fill=WINDOW, outline=EDGE, width=1)
    draw.rounded_rectangle([PAD, PAD, W - PAD, PAD + BAR], radius=RADIUS, fill=BAR_BG)
    draw.rectangle([PAD, PAD + BAR - 12, W - PAD, PAD + BAR], fill=BAR_BG)
    draw.line([(PAD, PAD + BAR), (W - PAD, PAD + BAR)], fill=(58, 63, 70))

    for index, color in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        cx = PAD + 22 + index * 22
        draw.ellipse([cx - 6, PAD + 13, cx + 6, PAD + 25], fill=color)

    draw.text((W / 2, PAD + 20), title, font=font(MONO, 13), fill=DIM, anchor="mm")

    mono = font(MONO, SIZE)
    bold = font(MONO_BOLD, SIZE)
    x = PAD + 24
    y = PAD + BAR + 20

    def prompt_line(text, caret):
        nonlocal y
        draw.text((x, y), prompt, font=bold, fill=PATH)
        offset = x + draw.textlength(prompt, font=bold) + 12
        draw.text((offset, y), "›", font=bold, fill=PROMPT)
        offset += draw.textlength("›", font=bold) + 12
        draw.text((offset, y), text, font=mono, fill=TEXT)
        offset += draw.textlength(text, font=mono)
        if caret:
            draw.rectangle([offset + 2, y + 4, offset + 11, y + 18], fill=TEXT)
        y += LINE

    for kind, payload in items:
        if kind == "cmd":
            prompt_line(payload, False)
        else:
            offset = x
            for text, style in payload:
                draw.text((offset, y), text, font=mono, fill=COLORS.get(style, TEXT))
                offset += draw.textlength(text, font=mono)
            y += LINE

    if typing is not None:
        prompt_line(typing, cursor)
    elif cursor:
        prompt_line("", True)

    return image


def build(story):
    frames, durations = [], []
    title = story.get("window", "echoes")
    prompt = story.get("prompt", "~")
    items = []

    frames.append(render(items, None, title, prompt, True))
    durations.append(420)

    for step in story["steps"]:
        command = step["command"]
        for cut in range(1, len(command) + 1):
            frames.append(render(items, command[:cut], title, prompt, True))
            durations.append(int(RNG.uniform(34, 58)))
        frames.append(render(items, command, title, prompt, True))
        durations.append(240)

        items.append(("cmd", command))
        for line in step["output"]:
            items.append(("out", line))
            frames.append(render(items, None, title, prompt, False))
            durations.append(120)
        frames.append(render(items, None, title, prompt, True))
        durations.append(760)

    hold = int(story.get("hold_ms", 2800))
    on, off = True, False
    for _ in range(int(hold / 500)):
        frames.append(render(items, None, title, prompt, on))
        durations.append(500)
        on, off = off, on

    return frames, durations


def encode(frames, durations):
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        listing = tmp / "frames.txt"
        with listing.open("w") as handle:
            for number, (image, ms) in enumerate(zip(frames, durations)):
                image.save(tmp / f"{number:05d}.png")
                handle.write(f"file '{(tmp / f'{number:05d}.png').as_posix()}'\nduration {ms / 1000:.3f}\n")
            handle.write(f"file '{(tmp / f'{len(frames) - 1:05d}.png').as_posix()}'\n")

        palette = tmp / "palette.png"
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
             "-vf", "fps=18,palettegen=max_colors=160:stats_mode=diff", str(palette)],
            check=True,
        )
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
             "-i", str(palette), "-lavfi", "fps=18,paletteuse=dither=bayer:bayer_scale=4",
             "-loop", "0", str(OUT_GIF)],
            check=True,
        )


def main():
    story = json.loads(STORY.read_text())
    frames, durations = build(story)
    OUT_GIF.parent.mkdir(parents=True, exist_ok=True)
    encode(frames, durations)
    poster_items = [("cmd", story["steps"][0]["command"]), ("out", story["steps"][0]["output"][0])]
    render(poster_items, None, story["window"], story["prompt"], True).save(OUT_POSTER, "WEBP", quality=92, method=6)
    print(f"wrote {OUT_GIF} ({OUT_GIF.stat().st_size // 1024} KiB, {len(frames)} frames)")
    print(f"wrote {OUT_POSTER}")


if __name__ == "__main__":
    main()
