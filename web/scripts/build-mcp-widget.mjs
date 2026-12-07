import { build } from "vite";
import react from "@vitejs/plugin-react";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = await build({
  root, configFile: false, publicDir: false, plugins: [react()],
  build: {
    write: false, cssCodeSplit: false, modulePreload: false, assetsInlineLimit: Infinity,
    rollupOptions: { input: resolve(root, "mcp-widget.html"), output: { inlineDynamicImports: true } },
  },
});
const files = output.output;
let html = files.find((file) => file.fileName === "mcp-widget.html").source;
for (const file of files) {
  if (file.type === "chunk") {
    html = html.replace(/<script[^>]+src="[^"]+"[^>]*><\/script>/, () =>
      '<script type="module">' + file.code.replace(/<\/script/gi, "<\\/script") + "</script>");
  } else if (file.fileName.endsWith(".css")) {
    html = html.replace(/<link[^>]+rel="stylesheet"[^>]*>/, () => "<style>" + file.source + "</style>");
  }
}
if (/<script[^>]+src=|<link[^>]+href=/.test(html)) throw new Error("MCP widget is not self-contained");
const dir = resolve(root, "dist/mcp-widget");
mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "index.html"), html);
