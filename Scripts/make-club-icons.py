#!/usr/bin/env python3
"""Build Club icons, Dock tiles, previews, and invite assets on macOS.

The app and the renderer share Gradely/Views/ClubWaveArt.swift.
Requires Xcode, Pillow and NumPy. --legacy reproduces pre-wave artwork.
Use --only gradients, --only colours, --only drawn or --only Tide,Fifty.
"""

import subprocess
import tempfile
import argparse

import importlib.util
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Gradely" / "Assets.xcassets"
SOURCE = ASSETS / "AppIconStandard.appiconset" / "standard-1024.png"
INVITE_PUBLIC = ROOT / "club-invite" / "public"
FONT = ROOT / "GradelyShared" / "Fonts" / "SpaceGrotesk-Bold.ttf"

# Name: (light, deep). Keep in step with ClubTheme in GradeyClub.swift.
COLOURS = {
    "Midnight": ((0x4A, 0x62, 0xC9), (0x10, 0x1A, 0x4D)),
    "Violet": ((0xC9, 0x9B, 0xFF), (0x6D, 0x28, 0xD9)),
    "Pink": ((0xFF, 0x9C, 0xCF), (0xDB, 0x27, 0x77)),
    "Gold": ((0xFF, 0xE2, 0x8A), (0xD9, 0x8A, 0x04)),
}

APPICON_CONTENTS = {
    "images": [
        {"filename": None, "idiom": "universal", "platform": "ios", "size": "1024x1024"},
        {
            "appearances": [{"appearance": "luminosity", "value": "dark"}],
            "filename": None, "idiom": "universal", "platform": "ios", "size": "1024x1024",
        },
        {
            "appearances": [{"appearance": "luminosity", "value": "tinted"}],
            "filename": None, "idiom": "universal", "platform": "ios", "size": "1024x1024",
        },
    ],
    "info": {"author": "xcode", "version": 1},
}


def app_icons_module():
    path = ROOT / "Scripts" / "make-app-icons.py"
    spec = importlib.util.spec_from_file_location("app_icons", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_json(path: Path, value) -> None:
    path.write_text(json.dumps(value, indent=2, separators=(",", " : ")) + "\n")


def preview(art: Image.Image, name: str) -> None:
    folder = ASSETS / f"ClubIconPreview{name}.imageset"
    folder.mkdir(exist_ok=True)
    filename = f"club-preview-{name.lower()}.png"
    art.convert("RGB").resize((180, 180), Image.LANCZOS).save(folder / filename, optimize=True)
    write_json(folder / "Contents.json", {
        "images": [{"filename": filename, "idiom": "universal"}],
        "info": {"author": "xcode", "version": 1},
    })


def invite_images(gold: Image.Image) -> None:
    INVITE_PUBLIC.mkdir(parents=True, exist_ok=True)
    gold.resize((512, 512), Image.LANCZOS).save(INVITE_PUBLIC / "club-icon.png", optimize=True)
    gold.resize((180, 180), Image.LANCZOS).save(INVITE_PUBLIC / "apple-touch-icon.png", optimize=True)

    # The link preview for Messages, Instagram and WhatsApp.
    width, height = 1200, 630
    card = Image.new("RGB", (width, height), (0x0B, 0x12, 0x10))
    glow = Image.new("RGB", (width, height), (0x17, 0xA1, 0x85))
    mask = Image.new("L", (width, height), 0)
    ImageDraw.Draw(mask).ellipse((-300, -420, 900, 520), fill=110)
    mask = mask.filter(ImageFilter.GaussianBlur(90))
    card = Image.composite(glow, card, mask)

    icon = gold.resize((300, 300), Image.LANCZOS)
    rounded = Image.new("L", (300, 300), 0)
    ImageDraw.Draw(rounded).rounded_rectangle((0, 0, 299, 299), radius=68, fill=255)
    card.paste(icon, (110, 165), rounded)

    draw = ImageDraw.Draw(card)
    title = ImageFont.truetype(str(FONT), 92)
    body = ImageFont.truetype(str(FONT), 40)
    draw.text((470, 205), "Gradey Club", font=title, fill=(255, 255, 255))
    draw.text((474, 330), "Pozvánka od kamaráda", font=body, fill=(0x1A, 0xFF, 0xBE))
    draw.text((474, 385), "An invite from a friend", font=body, fill=(0xB8, 0xC4, 0xC0))
    card.save(INVITE_PUBLIC / "og-image.png", optimize=True)


def write_icon(icons, name: str, art: Image.Image) -> None:
    """The iOS alternate icon, the Mac Dock tile and the picker thumbnail."""
    slug = name.lower()
    icon_dir = ASSETS / f"AppIconClub{name}.appiconset"
    icon_dir.mkdir(exist_ok=True)
    art.save(icon_dir / f"club-{slug}-1024.png", optimize=True)
    contents = json.loads(json.dumps(APPICON_CONTENTS))
    for image in contents["images"]:
        image["filename"] = f"club-{slug}-1024.png"
    write_json(icon_dir / "Contents.json", contents)

    dock_dir = ASSETS / f"ClubDockIcon{name}.imageset"
    dock_dir.mkdir(exist_ok=True)
    icons.dock_tile(art).save(dock_dir / f"club-{slug}-dock.png", optimize=True)
    write_json(dock_dir / "Contents.json", {
        "images": [{"filename": f"club-{slug}-dock.png", "idiom": "mac"}],
        "info": {"author": "xcode", "version": 1},
    })
    preview(art, name)
    print(f"Wrote AppIconClub{name}, ClubDockIcon{name} and ClubIconPreview{name}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--only", help="'colours', 'gradients', 'drawn', or comma-separated icon names")
    parser.add_argument("--legacy", action="store_true")
    args = parser.parse_args()
    only = args.only
    wanted = None if only is None else set(only.split(","))

    def wants(name: str, group: str) -> bool:
        return wanted is None or group in wanted or name in wanted

    icons = app_icons_module()
    source = Image.open(SOURCE)
    if not args.legacy:
        groups = {
            "colours": list(COLOURS),
            "gradients": ["Tide", "Sorbet", "Matcha", "Dusk", "Aurora", "Onyx", "Fifty"],
            "drawn": ["Founding", "Frost", "Hearts", "Spring", "Glitch", "Graduation", "Summer"],
        }
        names = [name for group, items in groups.items() for name in items if wants(name, group)]
        if not names:
            parser.error("No matching Club icons")
        with tempfile.TemporaryDirectory() as work:
            renderer = Path(work) / "render"
            subprocess.run(["swiftc", "-j", "4", "-parse-as-library", ROOT / "Gradely/Views/ClubWaveArt.swift",
                            ROOT / "Scripts/render-club-waves.swift", "-o", renderer], check=True)
            files = [Path(work) / f"{name}.png" for name in names]
            subprocess.run([renderer, *files], check=True)
            for path in files:
                with Image.open(path) as image:
                    art = image.convert("RGB")
                write_icon(icons, path.stem, art)
                if path.stem == "Tide":
                    invite_images(art)
        return

    if any(wants(name, "colours") for name in COLOURS):
        painted = {}
        for name, (light, deep) in COLOURS.items():
            if not wants(name, "colours"):
                continue
            art = icons.repaint(source, light, deep)
            painted[name] = art
            write_icon(icons, name, art)

        if wanted is None or "colours" in wanted:
            preview(source, "Default")
            # "Classic" means the Christmas icon from 29 November to 24 December.
            preview(Image.open(ASSETS / "AppIconChristmas.appiconset" / "christmas-1024.png"), "Christmas")

        if "Gold" in painted:
            invite_images(painted["Gold"])
            print("Wrote club-invite/public images")

    art_module = club_icon_art()
    for name, corners in art_module.GRADIENTS.items():
        if wants(name, "gradients"):
            write_icon(icons, name, art_module.gradient_icon(corners))

    for slug, _, make in art_module.DRAFTS:
        name = slug[0].upper() + slug[1:]
        if wants(name, "drawn"):
            write_icon(icons, name, make())


def club_icon_art():
    path = ROOT / "Scripts" / "club_icon_art.py"
    spec = importlib.util.spec_from_file_location("club_icon_art", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


if __name__ == "__main__":
    main()
