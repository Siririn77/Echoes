import json, sys, urllib.request, pathlib

key, base = sys.argv[1], sys.argv[2]
out = pathlib.Path("/tmp/ufotable3")
out.mkdir(exist_ok=True)

# Same composition as the banner that stands now: a wide side view, two figures head to
# head on still water, star above. Two of ufotable's habits are named as technique:
# line art weight and light shafts. Hands are kept small and simply drawn - at that scale
# the model keeps them legible instead of turning them into a blob.
base_prompt = (
    "Key visual for a Japanese animated film, ufotable night-scene style. "
    "CRISP CEL ANIMATION: thin consistent ink outlines, flat two-tone shading, hard-edged shadows, "
    "matte surfaces, no glossy plastic skin, no airbrush. "
    "WIDE SIDE VIEW: two young figures lie head to head on a mirror-still black lake, seen from a low "
    "camera, whole bodies in frame, small in the composition. Their inner arms reach sideways and their "
    "hands meet and clasp between them, drawn simply and correctly at this distance. "
    "Above: a deep indigo sky, one brilliant four-pointed star, thin gold constellation lines. "
    "Volumetric moonlight in visible shafts, hard rim light along hair and shoulders, fine light motes, "
    "mirror reflection broken into stars. Cinematic 2.39:1. No text, no letters."
)
negative = "deformed hands, fused fingers, extra fingers, six fingers, blob hands, glossy 3d render, plastic skin, oversaturated, watermark, text"

variants = {
    "v1": base_prompt + " The two bodies lie across the exact centre of the square frame, sky above, reflection below.",
    "v2": base_prompt + " The clasped hands are the brightest point after the star, lit from above; the bodies sit in the middle band of the square, not near the bottom.",
    "v3": base_prompt + " SQUARE FRAME, STACKED VERTICALLY: the big star sits in the upper quarter, the two bodies occupy the exact middle band of the frame, their reflection fills the lower quarter. Nothing important near the top or bottom edge.",
}

for name, prompt in variants.items():
    payload = json.dumps({
        "model": "wan2.7-image-pro",
        "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}]}],
        "size": "1664*928",
        "negative_prompt": negative,
    }).encode()
    request = urllib.request.Request(
        base + "/chat/completions",
        data=payload,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=900) as response:
            data = json.loads(response.read())
        url = data["output"]["choices"][0]["message"]["content"][0]["image"]
        urllib.request.urlretrieve(url, out / f"{name}.png")
        print(name, "ok", flush=True)
    except Exception as exc:
        print(name, "FAIL", exc, flush=True)
