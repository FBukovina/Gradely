import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_CODEPOINTS } from "../src/client/components/iconCodepoints.ts";
import { iconGlyph } from "../src/client/components/Primitives.tsx";

const clientRoot = resolve(import.meta.dirname, "../src/client");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry) && !entry.startsWith("iconCodepoints") ? [path] : [];
  });
}

// Icon names written as <Icon name="..."> or as an icon/iconName field.
function iconNamesInSource(): Map<string, string> {
  const names = new Map<string, string>();
  const patterns = [
    /<Icon\b[^>]*?\bname=(?:"([a-z0-9-]+)"|\{([^}]*)\})/gs,
    /\bicon(?:Name)?\s*[:=]\s*(?:"([a-z0-9-]+)"|\{([^}]*)\})/g,
  ];
  for (const file of sourceFiles(clientRoot)) {
    const text = readFileSync(file, "utf8");
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const literals = match[1] ? [match[1]] : [...(match[2] ?? "").matchAll(/"([a-z0-9]+(?:-[a-z0-9]+)+|[a-z]+(?:-?\d+)?)"/g)].map((m) => m[1]!);
        for (const name of literals) names.set(name, file.slice(clientRoot.length + 1));
      }
    }
  }
  return names;
}

describe("Hugeicons codepoints", () => {
  it("covers every icon the client uses, so Safari doesn't need ligatures", () => {
    const comparisons = new Set(["dark", "light", "system", "active", "on", "off", "auto"]);
    const used = iconNamesInSource();
    expect(used.size).toBeGreaterThan(40);
    const missing = [...used]
      .filter(([name]) => !comparisons.has(name) && ICON_CODEPOINTS[name] === undefined)
      .map(([name, file]) => `${name} (${file})`);
    expect(missing, "run python3 scripts/generate-icon-codepoints.py").toEqual([]);
  });

  it("renders a single private-use character instead of the name", () => {
    const glyph = iconGlyph("settings-01");
    expect([...glyph]).toHaveLength(1);
    expect(glyph.codePointAt(0)).toBeGreaterThanOrEqual(0xf0000);
    expect(iconGlyph("not-an-icon")).toBe("not-an-icon");
  });
});
