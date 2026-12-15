// Builds Gradey for Web into Vercel's Build Output API layout (.vercel/output),
// deployed with `vercel deploy --prebuilt`:
//   - static/                 the Vite client, served by Vercel's CDN
//   - functions/api/index.func the Hono BFF (src/server/vercel.ts) bundled for Node
//   - config.json             routes: /api/*, /mcp and the OAuth discovery
//                             documents -> function, SPA fallback, and the
//                             same security headers src/server/app.ts sets
// Run `npm run build` first; this script expects dist/client.
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, ".vercel/output");
const clientDist = resolve(root, "dist/client");
const funcDir = resolve(out, "functions/api/index.func");

if (!existsSync(resolve(clientDist, "index.html"))) {
  throw new Error("dist/client is missing. Run `npm run build` first.");
}

rmSync(out, { recursive: true, force: true });
mkdirSync(funcDir, { recursive: true });
cpSync(clientDist, resolve(out, "static"), { recursive: true });

// Keep the private recording inside the server function, never in the CDN files.
const reviewVideo = process.env.GRADEY_MCP_WALKTHROUGH || resolve(root, ".gradey-data/review-walkthrough.mp4");
if (process.env.GRADEY_MCP_WALKTHROUGH || existsSync(reviewVideo)) {
  cpSync(reviewVideo, resolve(funcDir, "review-walkthrough.mp4"));
}

await build({
  entryPoints: [resolve(root, "src/server/vercel.ts")],
  outfile: resolve(funcDir, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
  // Some dependencies are CommonJS and call require() for Node built-ins.
  banner: {
    js: 'import { createRequire as __gradeyCreateRequire } from "node:module"; const require = __gradeyCreateRequire(import.meta.url);',
  },
});

writeFileSync(
  resolve(funcDir, ".vc-config.json"),
  JSON.stringify(
    {
      runtime: "nodejs22.x",
      handler: "index.mjs",
      launcherType: "Nodejs",
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
      // QR challenges stream for up to 60 s; session streams reconnect after this.
      maxDuration: 300,
      regions: ["fra1"],
    },
    null,
    2,
  ),
);

// Mirrors the middleware in src/server/app.ts for responses the CDN serves.
const pageHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

writeFileSync(
  resolve(out, "config.json"),
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: "^/api(?:/.*)?$", dest: "/api/index" },
        // AI assistants: OAuth discovery and the MCP endpoint (src/server/connector).
        {
          src: "^/\\.well-known/(?:oauth-protected-resource|oauth-authorization-server|openid-configuration)(?:/mcp)?$",
          dest: "/api/index",
        },
        { src: "^/mcp$", dest: "/api/index" },
        // The plugin directory reads this extensionless proof as plain text.
        {
          src: "^/\\.well-known/openai-apps-challenge$",
          headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
          continue: true,
        },
        // Lets the Gradey app (iOS and Mac, same bundle id) use passkeys for this domain.
        {
          src: "^/\\.well-known/apple-app-site-association$",
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" },
          continue: true,
        },
        { src: "^/assets/(.*)$", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, continue: true },
        { src: "^/(.*)$", headers: pageHeaders, continue: true },
        { src: "^/privacy/(cs|en)/?$", dest: "/privacy/$1.html" },
        { handle: "filesystem" },
        { src: "^/(.*)$", dest: "/index.html" },
      ],
    },
    null,
    2,
  ),
);

console.log(`Vercel build output written to ${out}`);
