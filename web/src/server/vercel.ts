import { getRequestListener } from "@hono/node-server";
import { createProductionApp } from "./config.ts";

// Vercel function entry for /api/*, MCP and OAuth. The static client is served by Vercel's
// CDN with the same security headers (see scripts/build-vercel.mjs), so this
// handler only answers API requests, including the SSE streams.
const { app } = createProductionApp(process.env);

export default getRequestListener(app.fetch);
