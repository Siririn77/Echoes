import json, sys, urllib.request, pathlib

key, base = sys.argv[1], sys.argv[2]
out = pathlib.Path("/tmp/hands")
out.mkdir(exist_ok=True)

base_prompt = (
    "Wide cinematic anime key visual in the style of a symphonic album cover. Deep midnight blue starfield, "
    "one glowing four-pointed golden star high above, thin gold constellation lines. "
    "TWO YOUNG FIGURES LIE ON A MIRROR-STILL DARK LAKE, SIDE BY SIDE, HEADS AT OPPOSITE SIDES, AND THEIR HANDS "
    "ARE CLASPED TOGETHER IN THE VERY CENTRE OF THE IMAGE, fingers intertwined, clearly visible, anatomically "
    "correct hands with five fingers each. Their reflections dissolve into scattered stars. Painterly, soft rim "
    "light, gold and indigo palette, quiet intimacy. No text, no letters, no watermark."
)
variants = {
    "h1": base_prompt + " Composition: bodies form a long horizontal line, the joined hands are the focal point, lit by the star.",
    "h2": base_prompt + " Composition: they lie head to head at the centre, arms reaching up, hands clasped above their heads under the star.",
    "h3": base_prompt + " Composition: seen from above, two figures on their backs, hands linked in the middle, the lake mirrors the whole scene symmetrically.",
}

for name, prompt in variants.items():
    payload = json.dumps({
        "model": "wan2.7-image-pro",
        "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}]}],
        "size": "1664*928",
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
