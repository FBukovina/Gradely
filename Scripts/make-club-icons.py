#!/usr/bin/env python3
"""Paints the Gradey Club app icons from the regular one.

Same method as make-christmas-icon.py: every green background pixel is
repainted on a light-to-deep gradient of the Club colour, keeping its
brightness so the edges against the black lines stay clean. The paper, the
lines and the red A+ are left alone.

Writes, for each Club colour:
  AppIconClub<Name>.appiconset/club-<name>-1024.png  (iOS alternate icon)
  ClubDockIcon<Name>.imageset/club-<name>-dock.png    (Mac Dock tile)
  ClubIconPreview<Name>.imageset/…                    (picker thumbnail)
plus ClubIconPreviewDefault and ClubIconPreviewChristmas for the icons the
"Classic" choice stands for, and the invite page's images in
club-invite/public/.

Needs Pillow. Run from anywhere: python3 Scripts/make-club-icons.py
"""

import importlib.util
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Gradely" / "Assets.xcassets"
SOURCE = ASSETS / "AppIcon.appiconset" / "IMG_0362.png"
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


def christmas_module():
    path = ROOT / "Scripts" / "make-christmas-icon.py"
    spec = importlib.util.spec_from_file_location("christmas_icon", path)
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


def main() -> None:
    christmas = christmas_module()
    source = Image.open(SOURCE)
    painted = {}
    for name, (light, deep) in COLOURS.items():
        christmas.LIGHT_RED, christmas.DEEP_RED = light, deep
        art = christmas.repaint(source)
        painted[name] = art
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
        christmas.dock_tile(art).save(dock_dir / f"club-{slug}-dock.png", optimize=True)
        write_json(dock_dir / "Contents.json", {
            "images": [{"filename": f"club-{slug}-dock.png", "idiom": "mac"}],
            "info": {"author": "xcode", "version": 1},
        })
        preview(art, name)
        print(f"Wrote AppIconClub{name}, ClubDockIcon{name} and ClubIconPreview{name}")

    preview(source, "Default")
    # "Classic" means the Christmas icon from 29 November to 24 December.
    preview(Image.open(ASSETS / "AppIconChristmas.appiconset" / "christmas-1024.png"), "Christmas")

    invite_images(painted["Gold"])
    print("Wrote club-invite/public images")


if __name__ == "__main__":
    main()
