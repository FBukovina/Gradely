"""App Store creative assets, brand first: product page header (21:9) and search results (3:2).

The Gradey icon + wordmark and a short line sit inside Apple's safe area (centred on the canvas):
  header          3840 x 1646, safe 1646 x 661
  search results  3840 x 2560, safe 2168 x 1030
Devices sit outside the safe area as decoration, so a tight crop keeps the brand and loses only them.
Usage: python3 make_brand.py [--guides]  -> pages/brand-*.html
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PAGES = ROOT / "pages"

COPY = {
    "en": {"line": "School, <em>sorted.</em>", "chips": ["Marks", "Timetable", "Homework", "Absence"]},
    "cs": {"line": "Škola <em>v klidu.</em>", "chips": ["Známky", "Rozvrh", "Úkoly", "Absence"]},
}

SCREENS = {
    lang: {"iphone": f"iphone-today-{lang}.png", "ipad": f"ipad-marks-{lang}.png", "mac": f"mac-timetable-{lang}.png"}
    for lang in COPY
}

# k scales the lockup; devices are placed in canvas pixels (left, top, height or width).
ASSETS = {
    "header": {
        "w": 3840, "h": 1646, "safe_w": 1646, "safe_h": 661, "k": 1.0,
        "ipad": (-60, 360, 1240), "iphone": (560, 540, 1040), "mac": (2790, 400, 1500),
    },
    "search": {
        "w": 3840, "h": 2560, "safe_w": 2168, "safe_h": 1030, "k": 1.3,
        "ipad": (-330, 560, 1760), "iphone": (420, 900, 1420), "mac": (2760, 720, 1760),
    },
}

PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><style>
@font-face {{ font-family: "Space Grotesk"; font-weight: 700; src: url("../fonts/SpaceGrotesk-Bold.ttf"); }}
@font-face {{ font-family: "Space Grotesk"; font-weight: 500; src: url("../fonts/SpaceGrotesk-Medium.ttf"); }}
* {{ margin: 0; padding: 0; box-sizing: border-box; }}
html, body {{ width: {w}px; height: {h}px; overflow: hidden; }}
body {{
  position: relative;
  font-family: "Space Grotesk", sans-serif;
  background:
    radial-gradient({glow_w}px {glow_h}px at 50% 50%, rgba(26, 255, 190, 0.22), transparent 70%),
    radial-gradient({w}px {h}px at 0% 100%, rgba(31, 249, 140, 0.08), transparent 65%),
    radial-gradient({w}px {h}px at 100% 0%, rgba(26, 255, 190, 0.07), transparent 60%),
    linear-gradient(180deg, #08190f 0%, #0a2018 55%, #06140e 100%);
}}
.dev {{ position: absolute; filter: drop-shadow(0 {sh}px {sb}px rgba(0, 0, 0, 0.6)); }}
.mac img {{ display: block; width: 100%; }}
.frame {{ background: linear-gradient(145deg, #3a403e, #1c201f 40%, #2b302e); box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.08); }}
.frame .screen {{ position: relative; overflow: hidden; background: #000; height: 100%; }}
.frame img {{ display: block; width: 100%; height: 100%; object-fit: cover; }}
.island {{ position: absolute; top: 1.46%; left: 50%; transform: translateX(-50%); width: 21.52%; height: 3.84%; border-radius: 999px; background: #000; }}
.lockup {{ position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; z-index: 5; }}
.brand {{ display: flex; align-items: center; gap: {gap}px; }}
.icon {{ width: {icon}px; height: {icon}px; border-radius: 22.37%; box-shadow: 0 {ish}px {isb}px rgba(0, 0, 0, 0.45), 0 0 0 {ib}px rgba(255, 255, 255, 0.10); }}
.wordmark {{ height: {mark}px; filter: invert(1); }}
.line {{ margin-top: {line_mt}px; font-weight: 700; font-size: {line_fs}px; line-height: 1; letter-spacing: -0.03em; color: #f2fff8; white-space: nowrap; }}
.line em {{ font-style: normal; color: #1affbe; }}
.chips {{ margin-top: {chips_mt}px; font-weight: 500; font-size: {chips_fs}px; letter-spacing: 0.01em; color: rgba(225, 255, 240, 0.72); white-space: nowrap; }}
.chips i {{ font-style: normal; color: #1affbe; margin: 0 0.45em; }}
.guide {{ position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: {safe_w}px; height: {safe_h}px; outline: 6px dashed #ff3b6b; z-index: 9; }}
</style></head>
<body>
  <div class="dev frame ipad" style="left:{ipad_l}px; top:{ipad_t}px; height:{ipad_h}px; aspect-ratio:{ipad_ratio}; padding:{ipad_pad}px; border-radius:{ipad_r}px;"><div class="screen" style="border-radius:{ipad_ri}px;"><img src="../screens/{ipad}"></div></div>
  <div class="dev frame iphone" style="left:{iphone_l}px; top:{iphone_t}px; height:{iphone_h}px; aspect-ratio:{iphone_ratio}; padding:{iphone_pad}px; border-radius:{iphone_r}px;"><div class="screen" style="border-radius:{iphone_ri}px;"><img src="../screens/{iphone}"><div class="island"></div></div></div>
  <div class="dev mac" style="left:{mac_l}px; top:{mac_t}px; width:{mac_w}px;"><img src="../screens/{mac}"></div>
  <div class="lockup">
    <div class="brand"><img class="icon" src="../brand/icon.png"><img class="wordmark" src="../brand/wordmark.png"></div>
    <div class="line">{line}</div>
    <div class="chips">{chips}</div>
  </div>
  {guide}
</body></html>
"""


def main() -> None:
    guides = "--guides" in sys.argv
    PAGES.mkdir(exist_ok=True)
    for name, a in ASSETS.items():
        k = a["k"]
        ipad_l, ipad_t, ipad_h = a["ipad"]
        iphone_l, iphone_t, iphone_h = a["iphone"]
        mac_l, mac_t, mac_w = a["mac"]
        iphone_w = iphone_h * 1320 / 2868
        for lang, copy in COPY.items():
            screens = SCREENS[lang]
            html = PAGE.format(
                w=a["w"], h=a["h"], glow_w=round(a["safe_w"] * 1.1), glow_h=round(a["safe_h"] * 1.3),
                sh=round(ipad_h * 0.04), sb=round(ipad_h * 0.09),
                icon=round(250 * k), gap=round(56 * k), mark=round(212 * k),
                ish=round(18 * k), isb=round(44 * k), ib=max(2, round(3 * k)),
                line_mt=round(70 * k), line_fs=round(128 * k), chips_mt=round(42 * k), chips_fs=round(50 * k),
                line=copy["line"], chips="<i>·</i>".join(copy["chips"]),
                ipad_l=ipad_l, ipad_t=ipad_t, ipad_h=ipad_h,
                ipad_ratio=f"{2064 + 2 * round(ipad_h * 0.02)} / {2752 + 2 * round(ipad_h * 0.02)}",
                ipad_pad=round(ipad_h * 0.02), ipad_r=round(ipad_h * 0.055), ipad_ri=round(ipad_h * 0.035),
                iphone_l=iphone_l, iphone_t=iphone_t, iphone_h=iphone_h,
                iphone_ratio=f"{1320 + 2 * round(iphone_h * 0.012)} / {2868 + 2 * round(iphone_h * 0.012)}",
                iphone_pad=round(iphone_h * 0.012), iphone_r=round(iphone_w * 0.16), iphone_ri=round(iphone_w * 0.14),
                mac_l=mac_l, mac_t=mac_t, mac_w=mac_w,
                ipad=screens["ipad"], iphone=screens["iphone"], mac=screens["mac"],
                safe_w=a["safe_w"], safe_h=a["safe_h"],
                guide='<div class="guide"></div>' if guides else "",
            )
            (PAGES / f"brand-{name}-{lang}.html").write_text(html, encoding="utf-8")
            print(name, lang)


if __name__ == "__main__":
    main()
