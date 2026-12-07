"""CEG photos on a black background -> white background.

CEG's feed serves some photos (NTC machines, Gebol gloves, part of Rubi) as JPEGs whose background is black, most
likely transparent PNGs flattened on their side. On our light cards they look broken. This script writes a
retouched copy next to each of them:

  originals/ceg/img/<name>.webp  ->  originals/ceg/img/<name>-w.webp

scripts/ceg-catalog.py lists the "-w" copy instead of the original when it exists (a new file name, because the
shop caches a photo under its name for a month), scripts/import-ceg.ts uploads it.

  python scripts/ceg-white-background.py            retouch what is new (an existing "-w" copy is kept, so one
                                                     corrected by hand survives)
  python scripts/ceg-white-background.py --list     only list the photos with a black background

Needs: pip install pillow numpy scipy rembg

How the background is found: flat black joined to the border of the photo (and large flat-black areas enclosed
by the product, e.g. inside a handle) is background for certain. Next to it the noisy dark fringe is removed too,
but only where the segmentation model also sees background, so dark parts of the product itself (black gloves,
engines) are not eaten. SKIP: studio photos of black products on black, where this does more harm than good.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

IMAGES = Path(__file__).resolve().parent.parent / "originals" / "ceg" / "img"
SUFFIX = "-w"
SKIP = {
    "002106m-1",  # Knipex tool case with a reflection, photographed on black
    "58909-1",  # Rubi saw with a black frame
    "l4060001-1",  # black Lyra marker
}
# brightness (max of R, G, B): at most LOW = flat black, at most HIGH = dark fringe
LOW, HIGH = 6, 34
# how far from the flat black the fringe may reach (px), and the smallest enclosed flat-black area that counts
REACH, HOLE = 7, 1500
MODEL = "isnet-general-use"


def has_black_background(img: Image.Image) -> bool:
    lum = np.asarray(img.convert("RGB")).max(axis=2)
    b = max(2, min(lum.shape) // 50)
    border = np.concatenate([lum[:b].ravel(), lum[-b:].ravel(), lum[:, :b].ravel(), lum[:, -b:].ravel()])
    return bool((border < 40).mean() > 0.5)


def whiten(img: Image.Image, session) -> Image.Image:
    from rembg import remove

    img = img.convert("RGB")
    lum = np.asarray(img).max(axis=2)
    labels, count = ndimage.label(lum <= LOW)
    at_border = set(np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))) - {0}
    sizes = ndimage.sum(np.ones_like(labels), labels, range(1, count + 1))
    sure = np.isin(labels, [i for i in range(1, count + 1) if i in at_border or sizes[i - 1] >= HOLE])
    model_background = np.asarray(remove(img, session=session, post_process_mask=True).split()[-1]) < 128
    near = ndimage.binary_dilation(sure, iterations=REACH)
    background = sure | (near & model_background & (lum <= HIGH))
    background = ndimage.binary_dilation(background, iterations=1)
    mask = Image.fromarray(background.astype("uint8") * 255).filter(ImageFilter.GaussianBlur(0.7))
    return Image.composite(Image.new("RGB", img.size, "white"), img, mask)


def main() -> None:
    only_list = "--list" in sys.argv
    dark = []
    for path in sorted(IMAGES.glob("*.webp")):
        if path.stem.endswith(SUFFIX) or path.stem in SKIP:
            continue
        with Image.open(path) as img:
            if has_black_background(img):
                dark.append(path)
    todo = [p for p in dark if not p.with_name(p.stem + SUFFIX + ".webp").exists()]
    print(f"{len(dark)} photos with a black background, {len(todo)} without a retouched copy, {len(SKIP)} skipped by name")
    if only_list:
        for path in dark:
            print(" ", path.name)
        return
    if not todo:
        return
    from rembg import new_session

    session = new_session(MODEL)
    for path in todo:
        with Image.open(path) as img:
            whiten(img, session).save(path.with_name(path.stem + SUFFIX + ".webp"), "WEBP", quality=88, method=6)
        print("  retouched", path.name)


if __name__ == "__main__":
    main()
