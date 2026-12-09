#!/usr/bin/env python3
"""Writes Gradey's app icons for every platform from its two drawings.

The sources are the iOS alternate icons, which ship in every build:
  AppIconStandard.appiconset/standard-1024.png    the green paper
  AppIconChristmas.appiconset/christmas-1024.png  the paper in a Santa hat

`--primary` picks which one is the bundled icon, the one the App Store,
Finder, Launchpad, the Apple Watch and a fresh install show:

  python3 Scripts/make-app-icons.py --primary christmas   # from late November
  python3 Scripts/make-app-icons.py --primary standard    # after Christmas

Writes:
  AppIcon.appiconset/                 iOS (light, dark, tinted) and Mac sizes
  GradelyWatch AppIcon                fitted into the watch's circle
  ChristmasDockIcon, StandardDockIcon Mac Dock tiles, pre-masked
  ClubIconPreviewChristmas            the Club picker's "Classic" in season
  web/public/brand/icon-christmas.png Gradey for Web's favicon in season
and sets `SeasonalAppIcon.primaryIsChristmas` to match, so the app switches
to the other drawing only when the season and the bundled icon disagree.

`repaint()` and `dock_tile()` are also used by make-club-icons.py.
Needs Pillow and NumPy.
"""

import argparse
import colorsys
import json
import random
import re
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Gradely" / "Assets.xcassets"
STANDARD = ASSETS / "AppIconStandard.appiconset" / "standard-1024.png"
CHRISTMAS = ASSETS / "AppIconChristmas.appiconset" / "christmas-1024.png"
PRIMARY = ASSETS / "AppIcon.appiconset"
WATCH = ROOT / "GradelyWatch" / "GradelyWatch" / "Assets.xcassets" / "AppIcon.appiconset" / "GradelyWatchIcon.png"
WEB_FAVICON = ROOT / "web" / "public" / "brand" / "icon-christmas.png"
SEASONAL_SWIFT = ROOT / "Gradely" / "Support" / "SeasonalAppIcon.swift"

MAC_SIZES = [16, 32, 128, 256, 512]

# The macOS icon grid: an 824-point rounded square centred on a 1024 canvas.
MAC_CANVAS = 1024
MAC_SHAPE = 824
MAC_RADIUS = 185.4

# How much of the watch's circle the Christmas drawing may fill.
WATCH_FILL = 0.86


def repaint(image: Image.Image, light, deep) -> Image.Image:
    """Repaints the green background of the standard icon on a light-to-deep
    gradient, keeping each pixel's brightness so the edges stay clean."""
    image = image.convert("RGB")
    pixels = image.load()
    width, height = image.size
    for y in range(height):
        for x in range(width):
            r, g, b = pixels[x, y]
            hue, saturation, value = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if saturation < 0.12 or not 100 / 360 <= hue <= 190 / 360:
                continue
            t = min(max((saturation - 0.48) / 0.52, 0), 1)
            pixels[x, y] = tuple(
                round((l + (d - l) * t) * value) for l, d in zip(light, deep)
            )
    return image


def dock_tile(art: Image.Image) -> Image.Image:
    """The icon on the macOS grid with its shadow, for a running app's Dock tile."""
    scale = 4
    big = MAC_CANVAS * scale
    inset = (MAC_CANVAS - MAC_SHAPE) // 2 * scale
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (inset, inset, big - inset - 1, big - inset - 1),
        radius=MAC_RADIUS * scale,
        fill=255,
    )
    mask = mask.resize((MAC_CANVAS, MAC_CANVAS), Image.LANCZOS)

    offset = (MAC_CANVAS - MAC_SHAPE) // 2
    content = Image.new("RGBA", (MAC_CANVAS, MAC_CANVAS), (0, 0, 0, 0))
    content.paste(art.convert("RGB").resize((MAC_SHAPE, MAC_SHAPE), Image.LANCZOS), (offset, offset))
    content.putalpha(mask)

    shadow_alpha = ImageChops.offset(mask, 0, 10).filter(ImageFilter.GaussianBlur(12))
    shadow_alpha = shadow_alpha.point(lambda a: int(a * 0.3))
    shadow = Image.new("RGBA", (MAC_CANVAS, MAC_CANVAS), (0, 0, 0, 0))
    shadow.putalpha(shadow_alpha)
    return Image.alpha_composite(shadow, content)


class Layers:
    """Splits the Christmas drawing into the paper and hat (with their black
    outline) and the snowy gradient behind them.

    Everything reachable from the corners without crossing a black line is
    background. The gradient is linear, so it is refitted to fill the space
    under the paper, and the soft outer edge of the outline is kept as black
    with partial alpha.
    """

    def __init__(self, art: Image.Image):
        pixels = np.asarray(art.convert("RGB")).astype(float)
        height, width, _ = pixels.shape
        luminance = pixels[..., 0] * 0.299 + pixels[..., 1] * 0.587 + pixels[..., 2] * 0.114
        walls = Image.fromarray(np.where(luminance > 70, 255, 0).astype(np.uint8)).copy()
        for corner in [(0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1)]:
            if walls.getpixel(corner) == 255:
                ImageDraw.floodfill(walls, corner, 128)
        outside = np.array(walls) == 128

        ys, xs = np.mgrid[0:height, 0:width]
        plain = outside & (pixels[..., 1] < 140)
        basis = np.stack([np.ones(plain.sum()), xs[plain], ys[plain]], 1)
        gradient = np.stack(
            [self._plane(basis, pixels[..., k][plain], xs, ys) for k in range(3)], -1
        )

        drawing = Image.fromarray((~outside * 255).astype(np.uint8))
        ring = np.array(drawing.filter(ImageFilter.MaxFilter(7))) > 0
        edge = ring & outside
        coverage = np.clip(1 - (pixels / np.maximum(gradient, 1)).mean(-1), 0, 1)
        alpha = np.where(~outside, 1.0, np.where(edge, coverage, 0.0))
        colour = np.where(edge[..., None], 0.0, pixels)

        self.size = width
        self.gradient = gradient
        self.open_sky = outside & ~ring
        self.pixels = pixels
        self.foreground = Image.fromarray(
            np.dstack([colour, alpha * 255]).round().astype(np.uint8)
        )
        self.background = Image.fromarray(
            np.clip(np.where(ring[..., None], gradient, pixels), 0, 255).round().astype(np.uint8)
        )

    @staticmethod
    def _plane(basis, values, xs, ys):
        c = np.linalg.lstsq(basis, values, rcond=None)[0]
        return c[0] + c[1] * xs + c[2] * ys

    def snowflakes(self):
        """Cut-outs of the snowflakes in the open sky: (x, y, RGBA image)."""
        lift = (self.pixels - self.gradient).mean(-1) / np.maximum(255 - self.gradient, 1).mean(-1)
        whiteness = np.clip(lift, 0, 1)
        whiteness[~self.open_sky] = 0
        spots = Image.fromarray((whiteness > 0.25).astype(np.uint8) * 255)
        flakes, seen = [], np.zeros(whiteness.shape, bool)
        for y, x in zip(*np.nonzero(np.asarray(spots))):
            if seen[y, x]:
                continue
            probe = spots.copy()
            ImageDraw.floodfill(probe, (int(x), int(y)), 100)
            blob = np.asarray(probe) == 100
            seen |= blob
            by, bx = np.nonzero(blob)
            x0, y0, x1, y1 = bx.min() - 2, by.min() - 2, bx.max() + 3, by.max() + 3
            cut = np.dstack([np.full((y1 - y0, x1 - x0, 3), 255.0), whiteness[y0:y1, x0:x1] * 255])
            flakes.append(((x0 + x1) / 2, (y0 + y1) / 2, Image.fromarray(cut.round().astype(np.uint8))))
        return flakes

    def fitted_in_circle(self, fill: float) -> Image.Image:
        """The drawing shrunk so all of it shows inside a circular mask, with
        snow scattered over the sky the paper no longer covers."""
        size = self.size
        drawn = np.asarray(self.foreground.getchannel("A")) > 8
        (cx, cy), radius = enclosing_circle(drawn)
        scale = fill * size / 2 / radius
        small = self.foreground.resize((round(size * scale),) * 2, Image.LANCZOS)
        placed = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        placed.alpha_composite(small, (round(size / 2 - cx * scale), round(size / 2 - cy * scale)))

        def grown(mask, by):
            return np.array(Image.fromarray(mask.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(by))) > 0

        covered = grown(np.asarray(placed.getchannel("A")) > 0, 31)
        ys, xs = np.mgrid[0:size, 0:size]
        uncovered = grown(drawn, 9) & ((xs - size / 2) ** 2 + (ys - size / 2) ** 2 < (0.92 * size / 2) ** 2)
        canvas = self.background.convert("RGBA")
        scatter_snow(canvas, self.snowflakes(), covered, uncovered)
        canvas.alpha_composite(placed)
        return canvas.convert("RGB")


def scatter_snow(canvas, flakes, covered, region, gap=52, seed=7):
    rng = random.Random(seed)
    taken = [(x, y) for x, y, _ in flakes]
    height, width = region.shape
    for _ in range(4000):
        x, y = rng.uniform(0, width), rng.uniform(0, height)
        if not region[int(y), int(x)] or covered[int(y), int(x)]:
            continue
        if any((x - tx) ** 2 + (y - ty) ** 2 < gap ** 2 for tx, ty in taken):
            continue
        _, _, flake = rng.choice(flakes)
        fw, fh = flake.size
        if covered[max(0, int(y) - fh): int(y) + fh, max(0, int(x) - fw): int(x) + fw].any():
            continue
        canvas.alpha_composite(flake, (int(x - fw / 2), int(y - fh / 2)))
        taken.append((x, y))


def enclosing_circle(mask):
    """The smallest circle around the true pixels of `mask` (Welzl)."""
    ys, xs = np.nonzero(mask)
    points = set()
    for y in np.unique(ys):
        row = xs[ys == y]
        for px in (row.min(), row.max() + 1):
            points.update({(int(px), int(y)), (int(px), int(y) + 1)})
    hull = convex_hull(sorted(points))
    random.Random(1).shuffle(hull)
    centre, radius = hull[0], 0.0
    for i, p in enumerate(hull):
        if distance(p, centre) <= radius + 1e-7:
            continue
        centre, radius = p, 0.0
        for j, q in enumerate(hull[:i]):
            if distance(q, centre) <= radius + 1e-7:
                continue
            centre = ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
            radius = distance(p, centre)
            for k in hull[:j]:
                if distance(k, centre) > radius + 1e-7:
                    centre = circumcentre(p, q, k)
                    radius = distance(p, centre)
    return centre, radius


def distance(p, q):
    return ((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2) ** 0.5


def circumcentre(a, b, c):
    d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
    sa, sb, sc = a[0] ** 2 + a[1] ** 2, b[0] ** 2 + b[1] ** 2, c[0] ** 2 + c[1] ** 2
    return (
        (sa * (b[1] - c[1]) + sb * (c[1] - a[1]) + sc * (a[1] - b[1])) / d,
        (sa * (c[0] - b[0]) + sb * (a[0] - c[0]) + sc * (b[0] - a[0])) / d,
    )


def convex_hull(points):
    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for p in points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, indent=2, separators=(",", " : ")) + "\n")


def write_primary(art: Image.Image) -> None:
    for old in PRIMARY.glob("*.png"):
        old.unlink()
    art.save(PRIMARY / "app-icon-1024.png", optimize=True)
    images = [
        {"filename": "app-icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
        {
            "appearances": [{"appearance": "luminosity", "value": "dark"}],
            "filename": "app-icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024",
        },
        {
            "appearances": [{"appearance": "luminosity", "value": "tinted"}],
            "filename": "app-icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024",
        },
    ]
    for points in MAC_SIZES:
        for scale in (1, 2):
            name = f"mac-{points}{'@2x' if scale == 2 else ''}.png"
            art.resize((points * scale,) * 2, Image.LANCZOS).save(PRIMARY / name, optimize=True)
            images.append({"filename": name, "idiom": "mac", "scale": f"{scale}x", "size": f"{points}x{points}"})
    write_json(PRIMARY / "Contents.json", {"images": images, "info": {"author": "xcode", "version": 1}})


def write_imageset(name: str, filename: str, image: Image.Image, idiom: str = "universal") -> None:
    folder = ASSETS / f"{name}.imageset"
    folder.mkdir(exist_ok=True)
    image.save(folder / filename, optimize=True)
    write_json(folder / "Contents.json", {
        "images": [{"filename": filename, "idiom": idiom}],
        "info": {"author": "xcode", "version": 1},
    })


def set_swift_primary(christmas: bool) -> None:
    source = SEASONAL_SWIFT.read_text()
    updated, count = re.subn(
        r"static let primaryIsChristmas = (true|false)",
        f"static let primaryIsChristmas = {'true' if christmas else 'false'}",
        source,
    )
    if count != 1:
        raise SystemExit(f"primaryIsChristmas not found in {SEASONAL_SWIFT}")
    SEASONAL_SWIFT.write_text(updated)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--primary", choices=["christmas", "standard"], required=True)
    christmas_primary = parser.parse_args().primary == "christmas"

    standard = Image.open(STANDARD).convert("RGB")
    christmas = Image.open(CHRISTMAS).convert("RGB")

    write_primary(christmas if christmas_primary else standard)
    watch = Layers(christmas).fitted_in_circle(WATCH_FILL) if christmas_primary else standard
    watch.save(WATCH, optimize=True)

    write_imageset("ChristmasDockIcon", "christmas-dock.png", dock_tile(christmas), idiom="mac")
    write_imageset("StandardDockIcon", "standard-dock.png", dock_tile(standard), idiom="mac")
    write_imageset("ClubIconPreviewChristmas", "club-preview-christmas.png", christmas.resize((180, 180), Image.LANCZOS))
    dock_tile(christmas).resize((128, 128), Image.LANCZOS).save(WEB_FAVICON, optimize=True)

    set_swift_primary(christmas_primary)
    print(f"Primary icon: {'Christmas' if christmas_primary else 'standard'}. Wrote AppIcon, the watch icon, "
          "both Dock tiles, the Club preview and the web favicon.")


if __name__ == "__main__":
    main()
