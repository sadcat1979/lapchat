"""Generate Windows icons (ICO/PNG) for the Electron desktop client.

Usage: python scripts/make_icons.py
Source: ../../frontend/public/icons/icon-512.png
Output: ../assets/icon.ico, icon.png, tray.ico, tray.png
"""
from pathlib import Path
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SRC = ROOT.parent / "frontend" / "public" / "icons" / "icon-512.png"
OUT = ROOT / "assets"

def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    img = Image.open(SRC).convert("RGBA")
    img.save(OUT / "icon.png")
    img.save(
        OUT / "icon.ico",
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )
    tray = img.resize((32, 32), Image.LANCZOS)
    tray.save(OUT / "tray.png")
    tray.save(
        OUT / "tray.ico",
        format="ICO",
        sizes=[(32, 32), (24, 24), (16, 16)],
    )
    print("icons written to", OUT)
    for name in ("icon.png", "icon.ico", "tray.png", "tray.ico"):
        print(" ", name, (OUT / name).stat().st_size, "bytes")

if __name__ == "__main__":
    main()
