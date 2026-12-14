import { serve } from "@hono/node-server";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createProductionApp } from "./config.ts";

const envPath = resolve(process.cwd(), ".env");
if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
}

const { app, port, storeMode } = createProductionApp(process.env);

const clientDist = resolve(process.cwd(), "dist/client");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

if (existsSync(clientDist)) {
  app.get("*", (c) => {
    const pathname = new URL(c.req.url).pathname;
    if (pathname.startsWith("/api/")) {
      return c.json({ error: "Not found" }, 404);
    }
    const safeRel = pathname.replace(/^\/+/, "");
    if (safeRel && !safeRel.includes("..")) {
      const candidate = resolve(clientDist, safeRel);
      if (existsSync(candidate) && !candidate.endsWith("/")) {
        const dotIdx = candidate.lastIndexOf(".");
        const ext = dotIdx >= 0 ? candidate.slice(dotIdx) : "";
        const body = readFileSync(candidate);
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": MIME[ext] ?? "application/octet-stream" },
        });
      }
    }
    const indexHtml = readFileSync(resolve(clientDist, "index.html"), "utf8");
    return c.html(indexHtml);
  });
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(
    `Gradey for Web listening on http://127.0.0.1:${info.port} [store=${storeMode}]`,
  );
});
