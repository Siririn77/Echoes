#!/usr/bin/env python3
"""Composes the README banner from the generated key art.

The art itself comes from wan2.7-image-pro (Alibaba); assets/banner-source.webp is the
returned image, kept at 1400 px so the composition stays reproducible without a model
call. The script does what a model is bad at: the wide crop, the fade and the type.
"""

import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / "assets" / "fonts"
OUT = ROOT / "assets" / "banner.webp"

W, H = 2400, 1000
BAND = 210           # высота нижней плашки под название
GOLD = (214, 182, 122)
CREAM = (245, 239, 228)
DIM = (196, 204, 218)


def font(path, size, weight=None):
    face = ImageFont.truetype(str(path), size)
    if weight is not None:
        try:
            face.set_variation_by_axes([weight])
        except Exception:
            pass
    return face


def cover(art, size, focus=0.5, lift=0.0):
    """Кроп по принципу cover. focus — доля высоты, попадающая в центр кадра;
    lift сдвигает кадр вверх, чтобы сюжет не утонул в нижней плате."""
    target_w, target_h = size
    scale = max(target_w / art.width, target_h / art.height)
    resized = art.resize((round(art.width * scale), round(art.height * scale)), Image.LANCZOS)
    left = (resized.width - target_w) // 2
    top = int((resized.height - target_h) * focus - target_h * lift)
    top = max(0, min(top, resized.height - target_h))
    return resized.crop((left, top, left + target_w, top + target_h))


def four_point_star(image, cx, cy, length, waist=0.055, glow=2.2):
    """Четырёхлучевая звезда: два узких ромба крестом, диагональные лучи короче,
    плюс мягкое гало. Рисуется поверх неба, потому что при кропе в 2.4:1
    звезда из квадратного исходника не выживает."""
    layer = Image.new("RGB", image.size, (0, 0, 0))
    draw = ImageDraw.Draw(layer)
    arm = length
    thin = max(2.0, length * waist)
    for length_scale, width_scale in ((1.0, 1.0), (0.62, 0.55)):
        a, b = arm * length_scale, thin * width_scale
        draw.polygon([(cx - a, cy), (cx, cy - b), (cx + a, cy), (cx, cy + b)], fill=(255, 245, 222))
        draw.polygon([(cx, cy - a), (cx - b, cy), (cx, cy + a), (cx + b, cy)], fill=(255, 245, 222))
    halo = layer.filter(ImageFilter.GaussianBlur(length * 0.55)).point(lambda v: int(v * 0.55))
    core = layer.filter(ImageFilter.GaussianBlur(length * 0.12))
    # Сложение, а не смешение: чёрные поля слоя не должны гасить остальной кадр.
    return ImageChops.add(ImageChops.add(image, halo), core)


def compose(source, destination):
    art = Image.open(source).convert("RGB")
    canvas = cover(art, (W, H), focus=0.5, lift=0.0)

    image = canvas.copy()

    # Мягкое свечение: размытая копия, сложенная по светлому краю. Даёт тот самый
    # «bloom» вокруг звёзд, без которого картинка выглядит плоской.
    glow = image.filter(ImageFilter.GaussianBlur(28))
    image = Image.blend(image, Image.composite(image, glow, image.convert("L").point(lambda v: min(255, v * 2))), 0.22)

    # Переход к плате: арт уходит в темноту градиентом, а не обрезом по линейке.
    fade_top = H - int(BAND * 1.15)
    fade = Image.new("L", (W, H - fade_top), 0)
    fade_draw = ImageDraw.Draw(fade)
    for y in range(H - fade_top):
        fade_draw.line([(0, y), (W, y)], fill=int(255 * (y / (H - fade_top)) ** 1.1))
    image.paste(Image.new("RGB", (W, H - fade_top), (6, 10, 20)), (0, fade_top), fade)

    image = four_point_star(image, W * 0.5, H * 0.17, 62)

    # Draw создаётся после звезды: four_point_star возвращает новый объект, и всё,
    # нарисованное на старом, в файл не попадает.
    draw = ImageDraw.Draw(image)

    # Тонкая золотая линия, гаснущая к краям: рамка платы, а не подчёркивание.
    rule_y = H - BAND + 34
    for x in range(0, W):
        t = abs(x - W / 2) / (W / 2)
        alpha = max(0.0, 1.0 - t ** 1.4)
        if alpha <= 0.02:
            continue
        draw.point((x, rule_y), fill=tuple(int(6 + (c - 6) * alpha) for c in GOLD))

    title_font = font(FONTS / "Cinzel.ttf", 96, 600)
    tagline_font = font(FONTS / "CormorantGaramond.ttf", 40, 500)

    # Разрядка: у Cinzel она и есть главный приём, поэтому собираем по буквам.
    title = "ECHOES"
    spacing = 26
    widths = [draw.textlength(char, font=title_font) for char in title]
    total = sum(widths) + spacing * (len(title) - 1)
    x = (W - total) / 2
    for char, width in zip(title, widths):
        draw.text((x, H - BAND + 78), char, font=title_font, fill=CREAM)
        x += width + spacing

    # Подпись: разрядка и лёгкая тень, иначе на тёмном фоне текст тонет.
    tagline = "memory that says what it knows"
    tag_spacing = 3
    widths = [draw.textlength(char, font=tagline_font) for char in tagline]
    total = sum(widths) + tag_spacing * (len(tagline) - 1)
    x = (W - total) / 2
    for char, width in zip(tagline, widths):
        draw.text((x, H - BAND + 168), char, font=tagline_font, fill=CREAM)
        x += width + tag_spacing

    image.save(OUT, "WEBP", quality=92, method=6)
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KiB, {image.size[0]}x{image.size[1]})")


if __name__ == "__main__":
    compose(sys.argv[1] if len(sys.argv) > 1 else str(ROOT / "assets" / "banner-source.webp"), None)
