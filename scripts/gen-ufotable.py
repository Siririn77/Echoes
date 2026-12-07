import json, sys, urllib.request, pathlib

key, base = sys.argv[1], sys.argv[2]
out = pathlib.Path("/tmp/ufotable")
out.mkdir(exist_ok=True)

# ufotable's signature: crisp cel line art over painted skies, volumetric light shafts,
# bloom on highlights, particle motes, hard rim light. The prompt names the technique,
# not just the studio, or the model drifts back to its glossy default.
base_prompt = (
    "Key visual for a Japanese animated film, in the manner of ufotable's night scenes. "
    "CRISP TRADITIONAL CEL ANIMATION: thin precise ink line art, flat two-tone shading with hand-painted "
    "highlights, no airbrushed plastic skin, no glossy 3D render, no over-smoothed AI finish. "
    "Two young figures lie on a mirror-still dark lake beneath a night sky painted in deep indigo and teal, "
    "one brilliant four-pointed star above them, thin gold constellation lines. THEIR HANDS ARE CLASPED IN "
    "THE CENTRE OF THE FRAME, fingers intertwined, correct five-fingered hands. "
    "Volumetric moonlight, hard rim light on hair and shoulders, soft bloom on the brightest points, fine "
    "floating light motes, reflections on wet fabric. Cinematic 2.39:1 framing. No text, no letters."
)
variants = {
    "u1": base_prompt + " Composition: bodies form one long horizontal line across the frame; the joined hands sit exactly at centre, lit by the star.",
    "u2": base_prompt + " Composition: head to head at the centre, arms lifted, hands clasped above their heads directly under the star.",
    "u3": base_prompt + " Composition: shot from above, two figures on their backs on black water, hands linked in the middle, the lake mirroring the sky.",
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
