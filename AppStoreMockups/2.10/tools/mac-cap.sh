#!/bin/zsh
# Captures the scratch Gradey's frontmost window (a sheet comes with its parent).
# Usage: cap.sh <name>  -> mockups/screens/<name>.png and a small preview
S=${MOCKUP_WORK:?set MOCKUP_WORK to a scratch folder}
pid=$(pgrep -f "$S/macshots/Gradey.app/Contents/MacOS" | head -1)
# The window list is front to back; skip the thin menu-bar strips.
sleep 1.5
rm -f "$S/mockups/screens/$1.png"
for w in $("$S/macshots/windows" $pid | awk '$3 > 100 && $6 == "onscreen" {print $1}'); do
  screencapture -x -o -l $w "$S/mockups/screens/$1.png" 2>/dev/null && [ -s "$S/mockups/screens/$1.png" ] && break
done
python3 -c "
from PIL import Image
im = Image.open('$S/mockups/screens/$1.png'); print('$1', im.size)
im.convert('RGB').resize((im.width // 5, im.height // 5)).save('$S/macshots/preview.png')"
