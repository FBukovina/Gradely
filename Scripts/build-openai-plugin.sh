#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
output="${1:-$root/web/dist/gradey-openai-plugin.zip}"
python3 - "$root" "$output" <<'PY'
from pathlib import Path
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root, output = map(Path, sys.argv[1:])
output.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(output, "w", ZIP_DEFLATED) as archive:
    for name in ("plugin.json", "mcp.json"):
        archive.write(root / "integrations/openai" / name, name)
    archive.write(root / "web/public/brand/icon-standard.png", "assets/logo.png")
print(output)
PY
