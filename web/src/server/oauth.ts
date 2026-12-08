import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import QRCode from "qrcode";
import type { OAuthStore } from "./oauthStore.ts";
import {
  clientIpHash, generateOpaqueToken, isSecureRequest, parseCookies,
  safeCompareHex, serializeHttpOnlyCookie, sha256Hex, SlidingWindowRateLimiter,
  verifySameOriginRequest,
} from "./security.ts";

export const DEFAULT_MCP_ORIGIN = "https://gradey.openside.tech";
const SCOPE = "school:read";
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const OPENAI_CALLBACK = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/;
const OPENAI_METADATA = /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/;
const CLAUDE_METADATA = /^https:\/\/claude\.ai\/oauth\/[A-Za-z0-9._/-]+$/;
const AUTH_TTL_SECONDS = 180;

export interface OAuthOptions {
  origin?: string;
  demo?: { username: string; password: string };
  challengeToken?: string;
  fetchMetadata?: typeof fetch;
}

function redirectClient(uri: string): string | null {
  if (uri === "https://chatgpt.com/connector_platform_oauth_redirect" || OPENAI_CALLBACK.test(uri)) return "ChatGPT";
  if (uri === "https://claude.ai/api/mcp/auth_callback") return "Claude";
  return null;
}

function isLoopback(uri: string): boolean {
  return /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/[A-Za-z0-9/_-]*$/.test(uri);
}

async function metadataAllows(
  id: string, redirect: string, fetchMetadata: typeof fetch,
): Promise<string | null> {
  const expected = OPENAI_METADATA.test(id) ? "ChatGPT" : CLAUDE_METADATA.test(id) ? "Claude" : null;
  if (!expected) return null;
  const name = redirectClient(redirect);
  const nativeClaude = !name && id === "https://claude.ai/oauth/claude-code-client-metadata" && isLoopback(redirect);
  if (!nativeClaude && name !== expected) return null;
  const response = await fetchMetadata(id, {
    redirect: "error",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  let body = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      body += decoder.decode(value, { stream: true });
      if (body.length > 16_384) return null;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const metadata = JSON.parse(body + decoder.decode());
  if (metadata.client_id !== id || !Array.isArray(metadata.redirect_uris)) return null;
  const methods = metadata.token_endpoint_auth_methods_supported ?? [metadata.token_endpoint_auth_method];
  if (!Array.isArray(methods) || !methods.includes("none")) return null;
  const matched = metadata.redirect_uris.some((entry: unknown) =>
    entry === redirect || (nativeClaude && typeof entry === "string" && isLoopback(entry)
      && new URL(entry).hostname === new URL(redirect).hostname
      && new URL(entry).pathname === new URL(redirect).pathname)
    || (nativeClaude && typeof entry === "string" && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])\//.test(entry)
      && new URL(entry).hostname === new URL(redirect).hostname
      && new URL(entry).pathname === new URL(redirect).pathname));
  return matched ? (nativeClaude ? "Claude Code" : expected) : null;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

export function mountOAuth(parent: Hono, settings: {
  store?: OAuthStore;
  options?: OAuthOptions;
  allowedOrigins: Set<string>;
  forceSecureCookies?: boolean;
  now: () => Date;
}) {
  const app = new Hono();
  const { store, options } = settings;
  const origin = new URL(options?.origin ?? DEFAULT_MCP_ORIGIN).origin;
  const resource = origin + "/mcp";
  const metadataUrl = origin + "/.well-known/oauth-protected-resource/mcp";
  const unavailable = (c: Context) => c.json({ error: "temporarily_unavailable" }, 503);
  app.onError((_error, c) => unavailable(c));
  const authMetadata = {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    registration_endpoint: origin + "/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [SCOPE],
  };

  app.get("/.well-known/openai-apps-challenge", (c) => options?.challengeToken
    ? c.text(options.challengeToken, 200, { "Cache-Control": "no-store" }) : c.notFound());
  app.get("/.well-known/oauth-authorization-server", (c) => c.json(authMetadata));
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    app.get(path, (c) => c.json({
      resource, authorization_servers: [origin], scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"], resource_name: "Gradey",
    }));
  }

  const rate = new SlidingWindowRateLimiter(120, 60_000);
  const beginRate = new SlidingWindowRateLimiter(25, 60_000);
  const demoRate = new SlidingWindowRateLimiter(8, 60_000);
  app.use("/oauth/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!rate.allow(clientIpHash(c.req.raw), settings.now().getTime())) {
      c.header("Retry-After", "60");
      return c.json({ error: "temporarily_unavailable" }, 429);
    }
    await next();
  });
  app.use("/oauth/*", bodyLimit({ maxSize: 16_384 }));

  app.post("/oauth/register", async (c) => {
    if (!store) return unavailable(c);
    const input = await c.req.json().catch(() => null);
    const uris: unknown = input?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 ||
        uris.some((uri: unknown) => typeof uri !== "string" || !redirectClient(uri)) ||
        (input.token_endpoint_auth_method !== undefined && input.token_endpoint_auth_method !== "none") ||
        (input.grant_types !== undefined && (!Array.isArray(input.grant_types) ||
          input.grant_types.some((value: unknown) => value !== "authorization_code" && value !== "refresh_token"))) ||
        (input.response_types !== undefined && (!Array.isArray(input.response_types) ||
          input.response_types.some((value: unknown) => value !== "code")))) {
      return c.json({ error: "invalid_client_metadata" }, 400);
    }
    const id = generateOpaqueToken();
    await store("oauth-register", { id, redirectUris: [...new Set(uris)] });
    return c.json({
      client_id: id, client_id_issued_at: Math.floor(settings.now().getTime() / 1000),
      redirect_uris: [...new Set(uris)], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    }, 201);
  });

  const bindingCookie = (c: Context, id: string) =>
    (isSecureRequest(c.req.raw, settings.forceSecureCookies) ? "__Secure-" : "") + "gradey_oauth_" + id;

  app.get("/oauth/authorize", async (c) => {
    if (!store) return unavailable(c);
    if (!beginRate.allow(clientIpHash(c.req.raw), settings.now().getTime())) {
      return c.text("Too many authorization requests. Please try again later.", 429);
    }
    const search = new URL(c.req.url).searchParams;
    const get = (key: string) => search.get(key);
    const id = get("client_id");
    const redirectUri = get("redirect_uri");
    const pkce = get("code_challenge");
    const scope = get("scope") || SCOPE;
    const state = get("state");
    if ([...new Set(search.keys())].some((key) => search.getAll(key).length !== 1) ||
        !id || id.length > 512 || !redirectUri || redirectUri.length > 512 ||
        !pkce || !CHALLENGE.test(pkce) || get("code_challenge_method") !== "S256" ||
        get("response_type") !== "code" || (get("resource") !== null && get("resource") !== resource) ||
        scope !== SCOPE || (state && state.length > 1024)) {
      return c.text("Invalid OAuth request. Restart the connection in your AI app.", 400);
    }
    const clientName = CHALLENGE.test(id)
      ? ((await store("oauth-client", { id }))?.includes(redirectUri) ? redirectClient(redirectUri) : null)
      : await metadataAllows(id, redirectUri, options?.fetchMetadata ?? fetch).catch(() => null);
    if (!clientName) return c.text("OAuth client or redirect URI is not registered.", 400);
    const qrSecret = generateOpaqueToken();
    const browserSecret = generateOpaqueToken();
    const request = await store("oauth-begin", {
      clientId: id, clientName, redirectUri, pkce, scope, state, resource,
      qrHash: sha256Hex(qrSecret), bindingHash: sha256Hex(browserSecret),
    });
    const qr = await QRCode.toDataURL("gradey://pair?v=2&c=" + request.id + "&t=" + qrSecret, { width: 256 });
    const secure = isSecureRequest(c.req.raw, settings.forceSecureCookies);
    c.header("Set-Cookie", serializeHttpOnlyCookie(bindingCookie(c, request.id), browserSecret, {
      secure, maxAgeSeconds: AUTH_TTL_SECONDS, sameSite: "Strict", path: "/oauth/authorize/" + request.id,
    }));
    const cs = c.req.header("Accept-Language")?.split(",")[0]?.toLowerCase().startsWith("cs");
    return c.html('<!doctype html><html lang="' + (cs ? "cs" : "en") + '"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Gradey</title>' +
      '<style>body{font:1rem system-ui;max-width:36rem;margin:3rem auto;padding:0 1.2rem}label,input{display:block}input,button{font:inherit;margin:.35rem 0 .7rem}img{max-width:100%;height:auto}</style>' +
      '<main data-approval="' + request.id + '" data-expired="' + (cs ? "Kód vypršel. Zahajte připojení znovu." : "Code expired. Restart the connection.") + '"><h1>' +
      (cs ? "Připojit k " : "Connect to ") + escapeHtml(clientName) + '</h1><p>' +
      (cs ? "Gradey je neoficiální klient školního systému." : "Gradey is an unofficial school system client.") + '</p><p>' +
      (cs ? "Po schválení může AI zpracovat vaše známky, rozvrh, absenci a úkoly. Připojení můžete v Gradey kdykoli zrušit." :
        "Once approved, the AI provider can process your grades, timetable, absences and homework. Revoke access anytime in Gradey.") +
      '</p><p>' + (cs ? "Návrat na: " : "Return to: ") + escapeHtml(new URL(redirectUri).hostname) +
      '</p><h2>' + (cs ? "Schválit v aplikaci Gradey" : "Approve in the Gradey app") + '</h2><p>' +
      (cs ? "Na iPhonu otevřete Propojená zařízení v Gradey, naskenujte QR kód a zkontrolujte žádost." :
        "Open Linked Devices in Gradey on your iPhone, scan the QR code and review the request.") +
      '</p><img width="256" height="256" alt="QR" src="' + qr + '"><p id="pairing-status" role="status"></p>' +
      (options?.demo ? '<h2>' + (cs ? "Ukázková škola" : "Demo school") + '</h2>' +
        '<form method="post" action="/oauth/authorize/' + request.id + '/demo"><label>' + (cs ? "Uživatelské jméno" : "Demo username") +
        '<input name="username" autocomplete="username" required maxlength="256"></label><label>' + (cs ? "Heslo" : "Demo password") +
        '<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label><button>' +
        (cs ? "Přihlásit se do ukázky" : "Sign in to demo") + '</button></form>' : "") +
      '</main><script src="/oauth/pairing.js" defer></script></html>');
  });

  app.get("/oauth/pairing.js", (c) => c.body(
    'const main=document.querySelector("main"),status=document.querySelector("#pairing-status");' +
    'const end=Date.now()+180000;async function poll(){if(Date.now()>=end){status.textContent=main.dataset.expired;return}' +
    'try{const r=await fetch("/oauth/authorize/"+main.dataset.approval+"/complete",{method:"POST",headers:{"x-gradey-client":"web-v1"}});' +
    'if(r.ok&&r.status===200){location.replace((await r.json()).redirect);return}}catch{}setTimeout(poll,2500)}setTimeout(poll,2500);',
    200, { "Content-Type": "text/javascript; charset=utf-8" },
  ));

  app.post("/oauth/authorize/:id/:action", async (c) => {
    if (!store) return unavailable(c);
    const { id, action } = c.req.param();
    if (!UUID.test(id) || (action !== "demo" && action !== "complete")) return c.notFound();
    const browserSecret = parseCookies(c.req.header("Cookie") ?? null)[bindingCookie(c, id)];
    if (!browserSecret || !verifySameOriginRequest(c.req.raw, settings.allowedOrigins)) {
      return c.text("Authorization browser session is missing or invalid.", 403);
    }
    const demo = action === "demo";
    if (demo) {
      if (!options?.demo) return c.notFound();
      if (!demoRate.allow(clientIpHash(c.req.raw), settings.now().getTime())) return c.text("Try again later.", 429);
      const form = await c.req.parseBody();
      const matches = (input: unknown, expected: string) =>
        typeof input === "string" && input.length <= 256 && safeCompareHex(sha256Hex(input), sha256Hex(expected));
      const usernameOk = matches(form.username, options.demo.username);
      const passwordOk = matches(form.password, options.demo.password);
      if (!(usernameOk && passwordOk)) return c.text("Invalid demo credentials. Go back to try again.", 401);
    }
    const code = generateOpaqueToken();
    const result = await store("oauth-complete", { id, codeHash: sha256Hex(code), demo, bindingHash: sha256Hex(browserSecret) });
    if (!result) return demo ? c.text("Authorization expired. Restart the connection.", 409) : c.body(null, 202);
    const redirect = new URL(result.redirectUri);
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("iss", origin);
    if (result.state !== null) redirect.searchParams.set("state", result.state);
    c.header("Set-Cookie", serializeHttpOnlyCookie(bindingCookie(c, id), "", {
      secure: isSecureRequest(c.req.raw, settings.forceSecureCookies),
      path: "/oauth/authorize/" + id, maxAgeSeconds: 0, sameSite: "Strict",
    }));
    return demo ? c.redirect(redirect.href, 303) : c.json({ redirect: redirect.href });
  });

  app.post("/oauth/token", async (c) => {
    if (!store) return unavailable(c);
    if (!c.req.header("Content-Type")?.toLowerCase().startsWith("application/x-www-form-urlencoded") ||
        c.req.header("Authorization")) return c.json({ error: "invalid_request" }, 400);
    const raw = await c.req.text();
    if (raw.length > 4096) return c.json({ error: "invalid_request" }, 400);
    const form = new URLSearchParams(raw);
    if ([...new Set(form.keys())].some((key) => form.getAll(key).length !== 1) || form.has("client_secret") ||
        form.has("client_assertion")) return c.json({ error: "invalid_request" }, 400);
    const grant = form.get("grant_type");
    if (grant !== "authorization_code" && grant !== "refresh_token") {
      return c.json({ error: "unsupported_grant_type" }, 400);
    }
    const clientId = form.get("client_id");
    const code = form.get(grant === "authorization_code" ? "code" : "refresh_token");
    const verifier = form.get("code_verifier");
    const redirectUri = form.get("redirect_uri");
    if (!clientId || clientId.length > 512 || !code || !CHALLENGE.test(code) ||
        (grant === "authorization_code" && (!verifier || !VERIFIER.test(verifier) || !redirectUri))) {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (form.has("resource") && form.get("resource") !== resource) return c.json({ error: "invalid_target" }, 400);
    if (form.has("scope") && form.get("scope") !== SCOPE) return c.json({ error: "invalid_scope" }, 400);
    const access = generateOpaqueToken();
    const refresh = generateOpaqueToken();
    const result = await store("oauth-exchange", {
      grant, clientId, redirectUri, resource, hash: sha256Hex(code),
      pkce: verifier ? createHash("sha256").update(verifier).digest("base64url") : null,
      accessHash: sha256Hex(access), refreshHash: sha256Hex(refresh),
    });
    if (!result) return c.json({ error: "invalid_grant" }, 400);
    return c.json({
      access_token: access, token_type: "Bearer", refresh_token: refresh, expires_in: 600,
      scope: result.scope ?? SCOPE, resource,
    });
  });
  parent.route("/", app);
  return { resource, metadataUrl };
}
