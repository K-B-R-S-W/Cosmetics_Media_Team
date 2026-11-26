"""Compress Product Intel screenshots to webp for the archive.

Only writes the archive and the compressed set; the PNG set stays local so the
repo is not inflated past the 5 MB limit.
"""

from __future__ import annotations

import sys
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "docs" / "product-intel" / "screenshots"
OUT = Path(r"E:\kilo-tmp\product-intel-screenshots")
ZIP = Path(r"E:\kilo-tmp\product-intel-screenshots.zip")


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    total = 0
    count = 0
    for png in sorted(SRC.glob("*.png")):
        with Image.open(png) as image:
            if image.width > 1600:
                ratio = 1600 / image.width
                image = image.resize((1600, int(image.height * ratio)))
            target = OUT / f"{png.stem}.webp"
            image.save(target, format="WEBP", quality=72, method=6)
            total += target.stat().st_size
            count += 1
    with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as archive:
        for item in sorted(OUT.glob("*.webp")):
            archive.write(item, item.name)
    print(
        f"compressed {count} screenshots, {total / 1024 / 1024:.2f} MB webp, "
        f"zip {ZIP.stat().st_size / 1024 / 1024:.2f} MB at {ZIP}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
