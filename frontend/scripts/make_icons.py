"""Generates PWA icons for the corporate messenger (no external assets required).

Usage: python scripts/make_icons.py
Outputs: public/icons/icon-192.png, icon-512.png, icon-maskable-512.png
"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"
BASE = 1024

START = (79, 70, 229)    # #4f46e5
END = (124, 58, 237)     # #7c3aed
WHITE = (255, 255, 255, 255)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def make_icon(scale: float, rounded: bool) -> Image.Image:
    """scale: bubble size relative to canvas (smaller for maskable safe zone)."""
    img = Image.new("RGBA", (BASE, BASE), (0, 0, 0, 0))
    gradient = Image.new("RGBA", (BASE, BASE))
    px = gradient.load()
    for y in range(BASE):
        color = lerp(START, END, y / (BASE - 1))
        for x in range(BASE):
            # diagonal tint
            t = min(1.0, (x / (BASE - 1) + y / (BASE - 1)) / 2)
            c = lerp(color, lerp(START, END, t), 0.35)
            px[x, y] = (*c, 255)

    if rounded:
        mask = Image.new("L", (BASE, BASE), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, BASE - 1, BASE - 1], radius=int(BASE * 0.22), fill=255)
        img.paste(gradient, (0, 0), mask)
    else:
        img.paste(gradient, (0, 0))

    draw = ImageDraw.Draw(img)
    size = BASE * scale
    offset = (BASE - size) / 2

    # Chat bubble body
    bx0, by0 = offset, offset + size * 0.04
    bx1, by1 = offset + size, offset + size * 0.82
    draw.rounded_rectangle([bx0, by0, bx1, by1], radius=int(size * 0.2), fill=WHITE)

    # Bubble tail (bottom-left)
    tail = [
        (bx0 + size * 0.16, by1 - size * 0.06),
        (bx0 + size * 0.34, by1 - size * 0.06),
        (bx0 + size * 0.12, by1 + size * 0.14),
    ]
    draw.polygon(tail, fill=WHITE)

    # Three dots
    dot_r = size * 0.058
    cy = (by0 + by1) / 2
    for i, cx_rel in enumerate((0.3, 0.5, 0.7)):
        cx = bx0 + size * cx_rel
        color = (79, 70, 229, 255) if i != 1 else (124, 58, 237, 255)
        draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=color)

    return img


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    regular = make_icon(scale=0.62, rounded=True)
    maskable = make_icon(scale=0.52, rounded=False)

    regular.resize((512, 512), Image.LANCZOS).save(OUT_DIR / "icon-512.png")
    regular.resize((192, 192), Image.LANCZOS).save(OUT_DIR / "icon-192.png")
    maskable.resize((512, 512), Image.LANCZOS).save(OUT_DIR / "icon-maskable-512.png")
    print("Icons written to", OUT_DIR)


if __name__ == "__main__":
    main()
