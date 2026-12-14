"""Art for Gradey Club gradients, the founding icon and monthly drops.

Imported by make-club-icons.py. Each drawing starts from the standard green
paper (its outline and A+ cut out of the background), puts it on a new
background and adds hand-drawn bits in the same style: flat colour, thick
black outlines. Drawn at 4x and scaled down for smooth edges.

Needs Pillow and NumPy.
"""

import colorsys
import importlib.util
import json
import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Gradely" / "Assets.xcassets"
STANDARD = ASSETS / "AppIconStandard.appiconset" / "standard-1024.png"

S = 1024
SS = 4  # supersampling for hand-drawn shapes
INK = (16, 16, 16, 255)
LINE = 15  # outline width at 1024


def load_icons():
    spec = importlib.util.spec_from_file_location("app_icons", ROOT / "Scripts" / "make-app-icons.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ICONS = load_icons()
STANDARD_IMAGE = Image.open(STANDARD).convert("RGB")
LAYERS = ICONS.Layers(STANDARD_IMAGE)
PAPER = LAYERS.foreground  # RGBA paper with its outline

# The paper's corners in the standard drawing, clockwise from top-left.
CORNERS = np.array([(422, 15), (931, 203), (597, 1009), (92, 815)], float)
TILT = math.degrees(math.atan2(203 - 15, 931 - 422))  # ~20 degrees clockwise


# MARK: Backgrounds

def gradient(stops, angle=45.0, size=S):
    """Linear gradient through (t, rgb) stops, top-left light to bottom-right deep."""
    ys, xs = np.mgrid[0:size, 0:size].astype(float)
    a = math.radians(angle)
    t = (xs * math.cos(a) + ys * math.sin(a))
    t = (t - t.min()) / (t.max() - t.min())
    out = np.zeros((size, size, 3))
    ts = [s[0] for s in stops]
    for k in range(3):
        out[..., k] = np.interp(t, ts, [s[1][k] for s in stops])
    return Image.fromarray(out.round().astype(np.uint8))


def holo(size=S):
    """Iridescent foil: pastel hues drifting diagonally with a soft wave."""
    ys, xs = np.mgrid[0:size, 0:size].astype(float) / size
    t = 0.62 * (xs + ys) + 0.10 * np.sin(6.0 * xs - 3.0 * ys) + 0.06 * np.sin(11 * ys)
    hue = (0.83 - 0.55 * t) % 1.0
    sat = 0.38 + 0.10 * np.sin(5 * (xs - ys))
    val = 0.98 - 0.06 * t
    rgb = np.vectorize(colorsys.hsv_to_rgb)(hue, sat, val)
    img = np.stack(rgb, -1) * 255
    # A bright sheen across the middle.
    band = np.exp(-((xs - ys + 0.15) ** 2) / 0.02)
    img = img + (255 - img) * band[..., None] * 0.55
    return Image.fromarray(np.clip(img, 0, 255).round().astype(np.uint8))


# MARK: Paper placement

def placed_paper(scale=1.0, dx=0, dy=0):
    """The paper scaled about its bottom centre and moved; RGBA on a 1024 canvas."""
    if scale == 1.0 and dx == 0 and dy == 0:
        return PAPER.copy()
    size = round(S * scale)
    small = PAPER.resize((size, size), Image.LANCZOS)
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    # Keep the paper's bottom tip roughly where it was.
    anchor = np.array([597, 1009], float)
    offset = anchor - anchor * scale + np.array([dx, dy])
    canvas.alpha_composite(small, (round(offset[0]), round(offset[1])))
    return canvas


def paper_point(u, v, scale=1.0, dx=0, dy=0):
    """A point on the paper: u across the top edge (0 left, 1 right), v down the
    side (0 top, 1 bottom), after the same placement as placed_paper()."""
    tl, tr, br, bl = CORNERS
    top = tl + (tr - tl) * u
    bottom = bl + (br - bl) * u
    p = top + (bottom - top) * v
    anchor = np.array([597, 1009], float)
    return anchor + (p - anchor) * scale + np.array([dx, dy])


# MARK: Drawing helpers (supersampled layer)

class Layer:
    def __init__(self):
        self.image = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
        self.draw = ImageDraw.Draw(self.image)

    def shape(self, points, fill, outline=True, width=LINE):
        pts = [(x * SS, y * SS) for x, y in points]
        self.draw.polygon(pts, fill=fill)
        if outline:
            w = round(width * SS)
            self.draw.line(pts + [pts[0], pts[1]], fill=INK, width=w, joint="curve")

    def line(self, points, width=LINE, fill=INK):
        pts = [(x * SS, y * SS) for x, y in points]
        self.draw.line(pts, fill=fill, width=round(width * SS), joint="curve")
        r = width * SS / 2
        for x, y in (pts[0], pts[-1]):
            self.draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)

    def circle(self, centre, radius, fill, outline=True, width=LINE):
        x, y = centre[0] * SS, centre[1] * SS
        r = radius * SS
        if outline:
            w = width * SS / 2
            self.draw.ellipse((x - r - w, y - r - w, x + r + w, y + r + w), fill=INK)
        self.draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)

    def result(self):
        return self.image.resize((S, S), Image.LANCZOS)


def rotate_points(points, angle_deg, centre):
    a = math.radians(angle_deg)
    cx, cy = centre
    out = []
    for x, y in points:
        x0, y0 = x - cx, y - cy
        out.append((cx + x0 * math.cos(a) - y0 * math.sin(a), cy + x0 * math.sin(a) + y0 * math.cos(a)))
    return out


def heart_points(cx, cy, size, angle=0.0, n=90):
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        x = 16 * math.sin(t) ** 3
        y = -(13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t))
        pts.append((cx + x * size / 32, cy + y * size / 32))
    return rotate_points(pts, angle, (cx, cy))


def sparkle_points(cx, cy, r, angle=0.0, pinch=0.22, n=64):
    """A four-point star with curved sides."""
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        # astroid-like: |cos|^p, |sin|^p
        c, s = math.cos(t), math.sin(t)
        x = math.copysign(abs(c) ** 3, c)
        y = math.copysign(abs(s) ** 3, s)
        k = 1 + pinch
        pts.append((cx + x * r * k, cy + y * r * k))
    return rotate_points(pts, angle, (cx, cy))


def scatter(region_mask, count, min_gap, seed, margin=60):
    """Points in a boolean mask, at least min_gap apart."""
    rng = random.Random(seed)
    pts = []
    for _ in range(20000):
        if len(pts) >= count:
            break
        x, y = rng.uniform(margin, S - margin), rng.uniform(margin, S - margin)
        if not region_mask[int(y), int(x)]:
            continue
        if all((x - px) ** 2 + (y - py) ** 2 > min_gap ** 2 for px, py in pts):
            pts.append((x, y))
    return pts


def open_area(paper, grow=41):
    alpha = paper.getchannel("A").filter(ImageFilter.MaxFilter(grow))
    return np.asarray(alpha) < 10


def compose(background, *layers):
    canvas = background.convert("RGBA")
    for layer in layers:
        canvas.alpha_composite(layer)
    return canvas.convert("RGB")


# MARK: Permanent gradients

# Top left, top right, bottom left, bottom right. The two sides of the
# paper stay distinct even at Home Screen size.
# Recap reads the same palette. Keep the four corners in this order.
GRADIENTS = {
    name.capitalize(): ["#" + value for value in spec["corners"]]
    for name, spec in json.loads((ASSETS.parent / "Resources" / "ClubGradients.json").read_text()).items()
}


def gradient_icon(corners):
    """A four-corner colour field with a little breathing room for the mark."""
    from PIL import ImageColor

    tl, tr, bl, br = (np.array(ImageColor.getrgb(c), dtype=np.float32) for c in corners)
    t = np.linspace(0, 1, S, dtype=np.float32)
    t = t * t * (3 - 2 * t)
    x, y = t[None, :, None], t[:, None, None]
    top = tl + (tr - tl) * x
    bottom = bl + (br - bl) * x
    field = top + (bottom - top) * y
    paper = placed_paper(scale=0.82, dx=-15, dy=-89)
    return compose(Image.fromarray(field.round().astype(np.uint8)), paper)


# MARK: Icons

def founding():
    """Zakládající člen: holographic foil, sparkles and a gold crown."""
    scale, dx, dy = 0.88, 30, 10
    paper = placed_paper(scale, dx, dy)
    bg = holo()
    deco = Layer()
    for (x, y), r in zip(scatter(open_area(paper, 61), 7, 150, seed=3), [46, 30, 38, 24, 34, 28, 40]):
        deco.shape(sparkle_points(x, y, r, angle=12), (255, 255, 255, 255), width=10)
    crown = Layer()
    # Crown on the paper's top-left corner, tilted with the paper.
    base = paper_point(0.10, 0.02, scale, dx, dy)
    cx, cy = base[0] - 10, base[1] - 70
    w, h = 250, 150
    pts = [
        (cx - w / 2, cy + h / 2), (cx - w / 2 - 12, cy - h / 2 + 10), (cx - w / 4, cy),
        (cx, cy - h / 2 - 20), (cx + w / 4, cy), (cx + w / 2 + 12, cy - h / 2 + 10),
        (cx + w / 2, cy + h / 2),
    ]
    angle = TILT - 32
    crown.shape(rotate_points(pts, angle, (cx, cy)), (255, 196, 46, 255))
    band = [(cx - w / 2 + 4, cy + h / 2 - 34), (cx + w / 2 - 4, cy + h / 2 - 34),
            (cx + w / 2, cy + h / 2), (cx - w / 2, cy + h / 2)]
    crown.shape(rotate_points(band, angle, (cx, cy)), (236, 150, 20, 255), width=11)
    for px, py, col in [(cx - w / 2 - 12, cy - h / 2 + 10, (232, 60, 90, 255)), (cx, cy - h / 2 - 20, (60, 140, 255, 255)),
                        (cx + w / 2 + 12, cy - h / 2 + 10, (60, 200, 140, 255))]:
        (qx, qy), = rotate_points([(px, py)], angle, (cx, cy))
        crown.circle((qx, qy), 17, col, width=10)
    return compose(bg, deco.result(), paper, crown.result())


def frost():
    """Mráz: icy blue, snowflakes and a pile of snow on the paper."""
    scale, dx, dy = 0.9, 20, 20
    paper = placed_paper(scale, dx, dy)
    bg = gradient([(0, (0xE4, 0xF7, 0xFF)), (0.45, (0x7F, 0xC8, 0xF2)), (1, (0x1F, 0x5F, 0xB0))])
    deco = Layer()
    for (x, y), r in zip(scatter(open_area(paper, 41), 18, 80, seed=11), [12, 8, 16, 10, 7, 14, 9, 11, 18, 8, 12, 10, 7, 9, 15, 8, 11, 13]):
        deco.circle((x, y), r, (255, 255, 255, 255), outline=False)
    # A few six-armed flakes.
    for (x, y), r in zip(scatter(open_area(paper, 81), 4, 220, seed=5), [52, 40, 46, 36]):
        for k in range(3):
            a = math.radians(k * 60 + 15)
            deco.line([(x - r * math.cos(a), y - r * math.sin(a)), (x + r * math.cos(a), y + r * math.sin(a))], width=11, fill=(255, 255, 255, 255))
    snow = Layer()
    # A puffy cap of snow: overlapping discs along the top edge, outlined as one.
    a = math.radians(TILT - 90)
    out = (math.cos(a), math.sin(a))
    rng = random.Random(2)
    discs = []
    for i, u in enumerate(np.linspace(-0.02, 1.02, 9)):
        p = paper_point(u, 0.0, scale, dx, dy)
        r = 58 + 22 * math.sin(math.pi * min(max(u, 0), 1)) + rng.uniform(-8, 8)
        lift = r * 0.45
        discs.append((p[0] + out[0] * lift, p[1] + out[1] * lift, r))
    # A band so the cap sits flush on the paper.
    band = [tuple(paper_point(u, v, scale, dx, dy)) for u, v in [(-0.02, -0.01), (1.02, -0.01), (1.02, 0.06), (-0.02, 0.06)]]
    for x, y, r in discs:
        snow.circle((x, y), r, INK, outline=False, width=0)
        snow.circle((x, y), r + LINE / 2, INK, outline=False)
    snow.shape(band, INK, outline=True)
    for x, y, r in discs:
        snow.circle((x, y), r - LINE / 2, (255, 255, 255, 255), outline=False)
    inner = [tuple(paper_point(u, v, scale, dx, dy)) for u, v in [(-0.0, 0.0), (1.0, 0.0), (1.0, 0.052), (0.0, 0.052)]]
    snow.shape(inner, (255, 255, 255, 255), outline=False)
    # Icicles hanging over the paper.
    for u, length in [(0.22, 70), (0.36, 46), (0.58, 84), (0.74, 52), (0.88, 64)]:
        p0 = paper_point(u - 0.035, 0.05, scale, dx, dy)
        p1 = paper_point(u + 0.035, 0.05, scale, dx, dy)
        tip = paper_point(u, 0.05 + length / 873, scale, dx, dy)
        snow.shape([tuple(p0), tuple(p1), tuple(tip)], (196, 236, 255, 255), width=10)
    return compose(bg, deco.result(), paper, snow.result())


def hearts():
    """Srdíčka (February): pink, with hearts all around."""
    paper = placed_paper()
    bg = gradient([(0, (0xFF, 0xC2, 0xDA)), (0.5, (0xFF, 0x5C, 0x9A)), (1, (0xC2, 0x12, 0x4F))])
    deco = Layer()
    spots = scatter(open_area(paper, 31), 9, 120, seed=21, margin=40)
    rng = random.Random(4)
    for (x, y) in spots:
        size = rng.uniform(70, 120)
        fill = rng.choice([(255, 255, 255, 255), (232, 32, 72, 255), (255, 236, 244, 255)])
        deco.shape(heart_points(x, y, size, angle=rng.uniform(-25, 25)), fill, width=11)
    sticker = Layer()
    p = paper_point(0.30, 0.62)
    sticker.shape(heart_points(p[0], p[1], 190, angle=TILT), (232, 32, 72, 255))
    return compose(bg, deco.result(), paper, sticker.result())


def spring():
    """Jaro: fresh green and yellow, with daisies."""
    paper = placed_paper()
    bg = gradient([(0, (0xF4, 0xFF, 0xC2)), (0.5, (0x9B, 0xE8, 0x6A)), (1, (0x2F, 0xA8, 0x4F))])
    deco = Layer()

    def daisy(layer, x, y, r, petals=9, angle=0.0, petal=(255, 255, 255, 255), centre=(255, 200, 40, 255)):
        for k in range(petals):
            a = math.radians(angle + 360 * k / petals)
            px, py = x + math.cos(a) * r * 0.62, y + math.sin(a) * r * 0.62
            ell = []
            for i in range(40):
                t = 2 * math.pi * i / 40
                ex, ey = math.cos(t) * r * 0.42, math.sin(t) * r * 0.20
                ell.append((px + ex * math.cos(a) - ey * math.sin(a), py + ex * math.sin(a) + ey * math.cos(a)))
            layer.shape(ell, petal, width=9)
        layer.circle((x, y), r * 0.26, centre, width=9)

    rng = random.Random(8)
    for (x, y) in scatter(open_area(paper, 61), 7, 190, seed=12, margin=30):
        daisy(deco, x, y, rng.uniform(60, 92), angle=rng.uniform(0, 40),
              petal=rng.choice([(255, 255, 255, 255), (255, 210, 235, 255), (255, 255, 255, 255)]))
    pin = Layer()
    p = paper_point(0.12, 0.06)
    daisy(pin, p[0] + 10, p[1] + 20, 120, petals=10, angle=10)
    return compose(bg, deco.result(), paper, pin.result())


def glitch():
    """Apríl: the paper on a dark screen, glitched."""
    dark = ICONS.repaint(STANDARD_IMAGE, (0x4B, 0x1F, 0x8F), (0x0E, 0x05, 0x24))
    arr = np.asarray(dark).astype(int)
    out = arr.copy()
    shift = 16
    out[..., 0] = np.roll(arr[..., 0], -shift, axis=1)
    out[..., 2] = np.roll(arr[..., 2], shift, axis=1)
    rng = random.Random(41)
    for _ in range(9):
        y0 = rng.randint(80, 950)
        h = rng.randint(14, 46)
        off = rng.choice([-1, 1]) * rng.randint(24, 70)
        out[y0:y0 + h] = np.roll(out[y0:y0 + h], off, axis=1)
    img = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))
    # Scanlines.
    scan = np.ones((S, S, 1))
    scan[::6] = 0.86
    img = Image.fromarray((np.asarray(img) * scan).astype(np.uint8))
    return img


def graduation():
    """Maturita: a mortarboard with a gold tassel."""
    scale, dx, dy = 0.8, 40, 10
    paper = placed_paper(scale, dx, dy)
    bg = gradient([(0, (0xC8, 0xD6, 0xFF)), (0.5, (0x6F, 0x86, 0xF0)), (1, (0x27, 0x34, 0x9E))])
    deco = Layer()
    for (x, y), r in zip(scatter(open_area(paper, 61), 6, 170, seed=9), [34, 26, 30, 22, 28, 24]):
        deco.shape(sparkle_points(x, y, r), (255, 226, 120, 255), width=9)
    cap = Layer()
    top = paper_point(0.5, 0.0, scale, dx, dy)
    cx, cy = top[0] - 20, top[1] - 40
    angle = TILT - 8
    # Skull cap below the board.
    body = [(cx - 150, cy + 10), (cx + 150, cy + 10), (cx + 135, cy + 120), (cx - 135, cy + 120)]
    cap.shape(rotate_points(body, angle, (cx, cy)), (40, 40, 52, 255))
    # The board: a flat diamond seen from the front.
    board = [(cx, cy - 110), (cx + 290, cy - 5), (cx, cy + 80), (cx - 290, cy - 5)]
    cap.shape(rotate_points(board, angle, (cx, cy)), (54, 54, 70, 255))
    # Button and tassel.
    (bx, by), = rotate_points([(cx, cy - 15)], angle, (cx, cy))
    (tx, ty), = rotate_points([(cx + 230, cy + 10)], angle, (cx, cy))
    cap.line([(bx, by), (tx, ty), (tx + 6, ty + 150)], width=12, fill=(255, 196, 46, 255))
    tassel = [(tx - 22, ty + 140), (tx + 34, ty + 140), (tx + 40, ty + 230), (tx - 28, ty + 230)]
    cap.shape(tassel, (255, 196, 46, 255), width=10)
    cap.circle((bx, by), 20, (255, 196, 46, 255), width=10)
    return compose(bg, deco.result(), paper, cap.result())


def summer():
    """Léto: a sunset and sunglasses."""
    paper = placed_paper()
    bg = gradient([(0, (0xFF, 0xE1, 0x6B)), (0.45, (0xFF, 0x8A, 0x4C)), (1, (0xD9, 0x3A, 0x8C))], angle=60)
    deco = Layer()
    # Sun in the top-left corner.
    for k in range(12):
        a = math.radians(k * 30 + 8)
        deco.line([(200 + math.cos(a) * 118, 200 + math.sin(a) * 118), (200 + math.cos(a) * 160, 200 + math.sin(a) * 160)], width=14, fill=(255, 240, 160, 255))
    deco.circle((200, 200), 92, (255, 236, 140, 255), width=12)
    glasses = Layer()
    c = paper_point(0.42, 0.30)
    cx, cy = c
    angle = TILT

    def lens(ox):
        pts = []
        for i in range(60):
            t = 2 * math.pi * i / 60
            x = math.cos(t) * 118
            y = math.sin(t) * 84 + (18 if math.sin(t) > 0 else 0) * math.sin(t)
            pts.append((cx + ox + x, cy + y))
        return pts

    for ox in (-140, 140):
        glasses.shape(rotate_points(lens(ox), angle, (cx, cy)), (24, 24, 40, 255), width=18)
    glasses.line(rotate_points([(cx - 30, cy - 30), (cx, cy - 44), (cx + 30, cy - 30)], angle, (cx, cy)), width=18)
    # Shine.
    for ox in (-140, 140):
        glasses.line(rotate_points([(cx + ox - 70, cy - 30), (cx + ox - 30, cy - 52)], angle, (cx, cy)), width=14, fill=(255, 255, 255, 200))
    return compose(bg, deco.result(), paper, glasses.result())


# (asset name suffix, Czech name for the contact sheet, drawing)
DRAFTS = [
    ("founding", "Zakladatel", founding),
    ("frost", "Mráz", frost),
    ("hearts", "Srdíčka", hearts),
    ("spring", "Jaro", spring),
    ("glitch", "Apríl", glitch),
    ("graduation", "Maturita", graduation),
    ("summer", "Léto", summer),
]


def rounded(art, size):
    art = art.resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=size * 4 * 0.225, fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(art, (0, 0), mask)
    return out


def contact_sheet(path: Path) -> None:
    """Every drawing side by side with its name, for a quick look."""
    from PIL import ImageFont
    font = ImageFont.truetype(str(ROOT / "GradelyShared" / "Fonts" / "SpaceGrotesk-Bold.ttf"), 30)
    tile = 300
    sheet = Image.new("RGB", (len(DRAFTS) * (tile + 30) + 30, tile + 100), (245, 245, 247))
    draw = ImageDraw.Draw(sheet)
    for i, (slug, title, make) in enumerate(DRAFTS):
        icon = rounded(make(), tile)
        sheet.paste(icon, (30 + i * (tile + 30), 30), icon)
        draw.text((30 + i * (tile + 30), tile + 45), title, font=font, fill=(20, 20, 20))
    sheet.save(path)


if __name__ == "__main__":
    import sys
    contact_sheet(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("club-icons.png"))
