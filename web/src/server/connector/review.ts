import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context, Hono } from "hono";
import { html } from "hono/html";
import {
  clientIpHash, generateOpaqueToken, parseCookies, safeCompareTokenToHash, serializeHttpOnlyCookie,
  SlidingWindowRateLimiter, verifySameOriginRequest,
} from "../security.ts";
import { ConnectorKeys, type AuthorizationRequest, CONNECTOR_SCOPE } from "./tokens.ts";

type LedgerRequest = { action: "active"; id: string } |
  { action: "rotate"; id: string; previous: string | null; next: string };
export interface ReviewOptions {
  passwordHash: string;
  walkthrough?: string;
  ledger: (request: LedgerRequest) => Promise<boolean>;
}

export function reviewConfig(passwordHash: string | undefined, supabase: string, gateway: string): ReviewOptions | undefined {
  if (!passwordHash || !/^[a-f0-9]{64}$/.test(passwordHash) || !supabase || gateway.length < 32) return undefined;
  const clip = fileURLToPath(new URL("./review-walkthrough.mp4", import.meta.url));
  return {
    passwordHash,
    walkthrough: existsSync(clip) ? clip : undefined,
    async ledger(request) {
      const response = await fetch(new URL("/functions/v1/mcp-review-grants", supabase), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
        headers: { "content-type": "application/json", "x-gradey-bff-secret": gateway },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error("Review session service unavailable");
      return (await response.json()).ok === true;
    },
  };
}

const PATH = "/api/oauth/reviewer";
const COOKIE = "__Host-gradey_review";
const LOGIN_SECONDS = 900;

function page(c: Context, heading: string, content: ReturnType<typeof html>) {
  // A native form POST with no-referrer can carry Origin: null. Keep the
  // origin for the CSRF check without forwarding the OAuth URL or query.
  c.header("Referrer-Policy", "strict-origin");
  c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  return c.html(html`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Gradey · Plugin review</title>
    <style>
    *{box-sizing:border-box}body{margin:0;display:grid;min-height:100svh;place-items:center;background:radial-gradient(ellipse at top,#113e38,#081614 70%);color:#effaf8;font:16px/1.5 system-ui}
    main{max-width:440px;padding:32px}img{border-radius:13px;vertical-align:middle;margin-right:12px}
    main:has(video){max-width:960px}video{display:block;width:100%;border-radius:16px}
    header{font-size:21px;font-weight:650}small{color:#92eacb;display:block;margin-top:32px}
    h1{font-size:30px;line-height:1.15;letter-spacing:-.03em;margin:8px 0 16px}
    p{color:#c4d6d1}label{display:block;margin-top:16px}
    input,button{display:block;width:100%;margin-top:5px;border:1px solid #406a61;border-radius:12px;background:#0a201d;padding:13px;color:inherit;font:inherit}
    button{cursor:pointer;background:#85f3c9;color:#09241c;border:0;font-weight:650;margin-top:22px}
    button.secondary{background:transparent;color:#c4d6d1;margin-top:6px}a{color:#85f3c9}
    </style></head><body><main><header><img src="/brand/icon-standard.png" width="46" height="46" alt="">Gradey</header>
    <small>Private review · Sample data</small><h1>${heading}</h1>${content}</main></body></html>`);
}

export function mountReview(app: Hono, cfg: ReviewOptions, root: string, origins: Set<string>, now: () => Date) {
  // Review codes, access tokens and refresh tokens cannot be opened by the regular connector.
  // Removing or rotating the demo password also invalidates existing demo sessions.
  const key = createHmac("sha256", root).update("gradey-review-v1:" + cfg.passwordHash).digest("hex");
  const keys = new ConnectorKeys(key);
  const limiter = new SlidingWindowRateLimiter(10, 60_000);
  const cookie = (value: string) => serializeHttpOnlyCookie(COOKIE, value, {
    secure: true, sameSite: "Lax", maxAgeSeconds: value ? LOGIN_SECONDS : 0,
  });
  const login = (c: Context) => {
    const value = parseCookies(c.req.header("cookie") ?? null)[COOKIE];
    const proof = keys.unseal<{ exp: number; nonce: string }>("reviewLogin", value);
    return proof && proof.exp > now().getTime() ? proof : null;
  };
  const supported = (r: AuthorizationRequest) => {
    const url = new URL(r.redirectUri);
    return url.origin === "https://chatgpt.com" && !url.username && !url.password
      && (url.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[\w-]+$/.test(url.pathname))
      && r.scope === CONNECTOR_SCOPE;
  };
  const watch = PATH + "/walkthrough";
  const signIn = (c: Context, video = false) => page(c, video ? "Sign in to watch the walkthrough" : "Sign in to the demo", html`
    <p>Use your reviewer credentials. This fictional student account has no connection to a school.</p>
    <form method="post" action="${PATH}">
      ${video ? html`<input type="hidden" name="watch" value="1">` : ""}
      <label>Username<input name="username" required autocomplete="username"></label>
      <label>Password<input type="password" name="password" required autocomplete="current-password"></label>
      <button>Sign in</button>
    </form>`);
  app.get(PATH, c => signIn(c));
  if (cfg.walkthrough) {
    app.get(watch, c => login(c) ? page(c, "Gradey in eight examples", html`
      <p>Five examples show local MCP results for Alex Demo. The last three explain when ChatGPT should leave the school account untouched.</p>
      <video controls playsinline preload="metadata" src="${watch}.mp4"></video>
      <p>You can now connect Gradey in ChatGPT and choose “Allow sample data”.</p>`) : signIn(c, true));
    app.get(watch + ".mp4", async (c, next) => {
      if (!login(c)) return c.text("Sign in to watch this video.", 401);
      c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
      c.header("Cross-Origin-Resource-Policy", "same-origin");
      await next();
    }, serveStatic({ path: cfg.walkthrough }));
  }
  app.post(PATH, async c => {
    if (!verifySameOriginRequest(c.req.raw, origins)) return c.text("Forbidden", 403);
    if (!limiter.allow(clientIpHash(c.req.raw), now().getTime())) return c.text("Try again later.", 429);
    const form = await c.req.parseBody();
    if (form.username !== "reviewer" || typeof form.password !== "string"
      || !safeCompareTokenToHash(form.password, cfg.passwordHash)) {
      c.status(401);
      return page(c, "Could not sign in", html`<p>Check your reviewer credentials.</p><a href="${cfg.walkthrough && form.watch === "1" ? watch : PATH}">Try again</a>`);
    }
    const proof = keys.seal("reviewLogin", { nonce: generateOpaqueToken(), exp: now().getTime() + LOGIN_SECONDS * 1000 });
    c.header("Set-Cookie", cookie(proof));
    if (cfg.walkthrough && form.watch === "1") return c.redirect(watch, 303);
    return page(c, "Demo ready", html`<p>Return to ChatGPT in this browser and connect Gradey within 15 minutes.
      Choose “Allow sample data” to use the fictional account. No phone is needed.</p>
      ${cfg.walkthrough ? html`<p><a href="${watch}">Watch the walkthrough</a></p>` : ""}
      <form method="post" action="${PATH}/exit"><button class="secondary">Leave demo</button></form>`);
  });
  app.post(PATH + "/exit", c => {
    if (!verifySameOriginRequest(c.req.raw, origins)) return c.text("Forbidden", 403);
    c.header("Set-Cookie", cookie(""));
    return page(c, "Demo sign-in cleared", html`<p>You can close this tab.</p>`);
  });
  app.post(PATH + "/approve", async c => {
    if (!verifySameOriginRequest(c.req.raw, origins)) return c.text("Forbidden", 403);
    const proof = login(c);
    if (!proof) return c.text("Sign in again to use sample data.", 401);
    const form = await c.req.parseBody();
    const ticket = keys.openAuthorizationRequest(form.ticket, now().getTime()) as (AuthorizationRequest & { browser: string }) | null;
    if (!ticket || ticket.browser !== proof.nonce || !supported(ticket)) return c.text("Invalid demo request.", 400);
    const redirect = new URL(ticket.redirectUri);
    if (form.choice === "allow") {
      const code = keys.issueCode({
        clientId: ticket.clientId, sessionToken: generateOpaqueToken(), resource: ticket.resource, scope: ticket.scope,
      }, ticket.redirectUri, ticket.codeChallenge, now().getTime());
      redirect.searchParams.set("code", code);
    } else redirect.searchParams.set("error", "access_denied");
    if (ticket.state) redirect.searchParams.set("state", ticket.state);
    redirect.searchParams.set("iss", new URL(ticket.resource).origin);
    c.header("Set-Cookie", cookie(""));
    // Finish the form on our origin. Safari can block a cross-site redirect
    // chain under form-action, leaving the user on a consumed consent form.
    if (c.req.header("accept")?.includes("text/html")) {
      c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
      c.header("Content-Security-Policy", "default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
      c.header("Referrer-Policy", "no-referrer");
      return c.html(html`<!doctype html><html lang="en"><head><meta charset="utf-8">
        <meta http-equiv="refresh" content="0;url=${redirect.href}">
        <title>Return to ChatGPT</title></head><body>
        <a rel="noreferrer" href="${redirect.href}">Continue to ChatGPT</a></body></html>`);
    }
    return c.redirect(redirect.toString(), 303);
  });
  return {
    keys, ledger: cfg.ledger,
    consent(c: Context, r: AuthorizationRequest) {
      const proof = login(c);
      if (!proof || !supported(r)) return null;
      const request = { ...r, browser: proof.nonce };
      return page(c, "Connect the demo to ChatGPT?", html`
        <p>ChatGPT will be able to read Alex Demo’s fictional marks, timetable, attendance and homework.
        No school records will be changed. Return address: ${new URL(r.redirectUri).hostname}</p>
        <form method="post" action="${PATH}/approve">
          <input type="hidden" name="ticket" value="${keys.sealAuthorizationRequest(request)}">
          <button name="choice" value="allow">Allow sample data</button>
          <button class="secondary" name="choice" value="cancel">Cancel</button>
        </form>`);
    },
  };
}
