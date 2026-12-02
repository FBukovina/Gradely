"""Writes one HTML page per App Store mockup (style: straight device, big headline).

Spec entries: {"device", "slug", "layout": "phone"|"web", "screens": {lang: file},
"web": {lang: file} (web layout only), "copy": {lang: [headline with *accent*, subline]}}.
Headlines use Space Grotesk only; nothing here may fall back to a serif.
"""
import html
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PAGES = ROOT / "pages"

DEVICES = {
    # Canvas size and how the phone sits on it. The island is measured on the
    # iPhone 18 Pro Max simulator: 284 x 110 px at y 42 of a 1320 x 2868 screen.
    "iphone": {"w": 1320, "h": 2868, "device_w": 1000, "top": 700, "aspect": 2868 / 1320,
               "radius": 150, "bezel": 17, "island": True, "copy_top": 150, "side": 110,
               "h1": 122, "p": 46, "p_max": 1040,
               "laptop_top": 660, "laptop_side": 60, "small_right": 80, "small_top": 1300,
               "small_w": 560, "small_pad": 10, "small_radius": 84},
    # iPad Pro 13": no island; the camera sits in the landscape edge, so the
    # portrait frame is an even bezel.
    "ipad": {"w": 2064, "h": 2752, "device_w": 1560, "top": 640, "aspect": 2752 / 2064,
             "radius": 74, "bezel": 26, "island": False, "copy_top": 140, "side": 160,
             "h1": 132, "p": 54, "p_max": 1500,
             "laptop_top": 620, "laptop_side": 90, "small_right": 120, "small_top": 1440,
             "small_w": 760, "small_pad": 16, "small_radius": 48},
    # Mac: a captured window (screencapture -o, transparent corners) under the copy.
    "mac": {"w": 2880, "h": 1800, "device_w": 1960, "top": 420, "aspect": 1, "frame": "window",
            "radius": 0, "bezel": 0, "island": False, "copy_top": 120, "side": 320,
            "h1": 112, "p": 48, "p_max": 2240,
            "laptop_top": 0, "laptop_side": 0, "small_right": 0, "small_top": 0,
            "small_w": 0, "small_pad": 0, "small_radius": 0},
}

CSS = """
@font-face { font-family: "Space Grotesk"; font-weight: 700; src: url("../fonts/SpaceGrotesk-Bold.ttf"); }
@font-face { font-family: "Space Grotesk"; font-weight: 500; src: url("../fonts/SpaceGrotesk-Medium.ttf"); }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: %(w)dpx; height: %(h)dpx; overflow: hidden; }
body {
  font-family: "Space Grotesk";
  background:
    radial-gradient(1200px 900px at 85%% 8%%, rgba(26, 255, 190, 0.16), transparent 70%%),
    radial-gradient(900px 900px at 0%% 100%%, rgba(31, 249, 140, 0.08), transparent 70%%),
    linear-gradient(180deg, #08190f 0%%, #0a2018 55%%, #06140e 100%%);
  color: #f2fff9;
  position: relative;
}
.copy { position: absolute; left: %(side)dpx; right: %(side)dpx; top: %(copy_top)dpx; }
h1 { font-weight: 700; font-size: %(h1)dpx; line-height: 1.02; letter-spacing: -0.035em; }
h1 em { font-style: normal; color: #1affbe; }
p { margin-top: 34px; font-weight: 500; font-size: %(p)dpx; line-height: 1.28; letter-spacing: -0.01em; color: rgba(242, 255, 249, 0.66); max-width: %(p_max)dpx; }
.device {
  position: absolute; left: 50%%; top: %(top)dpx; transform: translateX(-50%%);
  width: %(device_w)dpx; padding: %(bezel)dpx; border-radius: %(radius)dpx;
  background: linear-gradient(145deg, #3a403e, #1c201f 40%%, #2b302e);
  box-shadow: 0 60px 140px rgba(0, 0, 0, 0.55), inset 0 0 0 2px rgba(255, 255, 255, 0.08);
}
.screen { position: relative; border-radius: %(inner_radius)dpx; overflow: hidden; background: #000; aspect-ratio: 1 / %(aspect).5f; }
.screen img { display: block; width: 100%%; height: 100%%; object-fit: cover; }
.island { position: absolute; top: 1.46%%; left: 50%%; transform: translateX(-50%%); width: 21.52%%; height: 3.84%%; border-radius: 999px; background: #000; }
/* Web layout: a laptop with the web app, and the phone in front of its corner. */
.laptop { position: absolute; left: %(laptop_side)dpx; right: %(laptop_side)dpx; top: %(laptop_top)dpx; }
.lid { padding: 20px 20px 24px; border-radius: 38px 38px 0 0; background: #141817; box-shadow: 0 60px 140px rgba(0, 0, 0, 0.55), inset 0 0 0 2px rgba(255, 255, 255, 0.09); }
.lid img { display: block; width: 100%%; border-radius: 10px; }
.deck { height: 30px; margin: 0 -50px; border-radius: 0 0 28px 28px; background: linear-gradient(180deg, #4a514e, #232827 70%%); box-shadow: 0 30px 60px rgba(0, 0, 0, 0.45); }
.deck::before { content: ""; display: block; width: 220px; height: 12px; margin: 0 auto; border-radius: 0 0 12px 12px; background: #2a302e; }
.device.small { left: auto; right: %(small_right)dpx; top: %(small_top)dpx; transform: none; width: %(small_w)dpx; padding: %(small_pad)dpx; border-radius: %(small_radius)dpx; }
.device.small .screen { border-radius: %(small_inner)dpx; }
.window { position: absolute; left: 50%%; top: %(top)dpx; transform: translateX(-50%%); }
/* A sheet taller than its window (Recap) shrinks to fit instead of running off the canvas. */
.window img { display: block; width: auto; height: auto; max-width: %(device_w)dpx; max-height: %(win_max_h)dpx; filter: drop-shadow(0 50px 110px rgba(0, 0, 0, 0.6)); }
"""

PHONE = '<div class="device%(cls)s"><div class="screen"><img src="../screens/%(screen)s">%(island)s</div></div>'

PAGE = """<!doctype html>
<html><head><meta charset="utf-8"><style>%(css)s</style></head>
<body>
  <div class="copy"><h1>%(headline)s</h1><p>%(sub)s</p></div>
  %(body)s
</body></html>
"""


def accent(text: str) -> str:
    return re.sub(r"\*(.+?)\*", r"<em>\1</em>", html.escape(text))


def main() -> None:
    spec = json.loads((ROOT / sys.argv[1]).read_text(encoding="utf-8"))
    PAGES.mkdir(exist_ok=True)
    for item in spec:
        d = DEVICES[item["device"]]
        css = CSS % {**d, "inner_radius": d["radius"] - d["bezel"], "small_inner": d["small_radius"] - d["small_pad"],
                     "win_max_h": d["h"] - d["top"] - 50}
        island = '<div class="island"></div>' if d["island"] else ""
        for lang, (headline, sub) in item["copy"].items():
            phone = PHONE % {"screen": item["screens"][lang], "island": island,
                             "cls": " small" if item.get("layout") == "web" else ""}
            if d.get("frame") == "window":
                body = f'<div class="window"><img src="../screens/{item["screens"][lang]}"></div>'
            elif item.get("layout") == "web":
                body = (f'<div class="laptop"><div class="lid"><img src="../screens/{item["web"][lang]}"></div>'
                        f'<div class="deck"></div></div>{phone}')
            else:
                body = phone
            name = f'{item["device"]}-{item["slug"]}-{lang}'
            page = PAGE % {"css": css, "headline": accent(headline), "sub": html.escape(sub), "body": body}
            (PAGES / f"{name}.html").write_text(page, encoding="utf-8")
            print(name, d["w"], d["h"])


if __name__ == "__main__":
    main()
