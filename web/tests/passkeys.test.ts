import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SqliteWebDeviceStore } from "../src/server/store.ts";
import { SchoolProviderProxy } from "../src/server/schoolClient.ts";
import { SoftAuthenticator } from "./helpers/softAuthenticator.ts";

const SECRET_KEY = "passkey-test-encryption-key-with-32-plus-characters!!";
const ORIGIN = "https://web.gradey.app";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const DAY_MS = 24 * 60 * 60 * 1000;

function cookieValue(setCookie: string | null, name: string): string | null {
  if (!setCookie) return null;
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]*)`, "i").exec(setCookie);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function harness() {
  let now = new Date("2026-12-10T09:00:00.000Z");
  const dir = mkdtempSync(join(tmpdir(), "gradey-passkeys-"));
  const dbPath = join(dir, "test.sqlite");
  const store = new SqliteWebDeviceStore(dbPath, SECRET_KEY, { passkeyOrigins: [ORIGIN] });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

  // A school whose refresh tokens are single-use, and which can sign the
  // student out (schoolSignedOut).
  let accessToken = "access-1";
  let refreshToken = "refresh-1";
  let refreshCalls = 0;
  let schoolSignedOut = false;
  const school: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/api/login") {
      const params = new URLSearchParams(init?.body?.toString() ?? "");
      if (schoolSignedOut || params.get("refresh_token") !== refreshToken) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      refreshCalls += 1;
      accessToken = `access-${refreshCalls + 1}`;
      refreshToken = `refresh-${refreshCalls + 1}`;
      return Response.json({
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (new Headers(init?.headers).get("Authorization") !== `Bearer ${accessToken}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (url.pathname === "/api/3/user") {
      return Response.json({ UserUID: "S-42", FullName: "Filip Bukovina", Class: { Abbrev: "4.A" } });
    }
    return new Response("Not Found", { status: 404 });
  };

  const app = createGradeyWebApp({
    store,
    csrfSecret: SECRET_KEY,
    schoolProxy: new SchoolProviderProxy(store, school),
    forceSecureCookies: true,
    allowedOrigins: [ORIGIN],
    now: () => now,
    verifyMobileToken: async (jwt) => (jwt === "user-a-jwt" ? { userId: USER_ID } : null),
  });

  const call = (
    path: string,
    init: RequestInit & { ua?: string; cookie?: string; csrf?: string; browserKey?: string } = {},
  ) => {
    const headers = new Headers(init.headers);
    headers.set("User-Agent", init.ua ?? SAFARI_MAC);
    headers.set("Origin", ORIGIN);
    const cookies = [
      init.cookie ? `__Host-gradey_session=${encodeURIComponent(init.cookie)}` : null,
      init.browserKey ? `__Host-gradey_browser=${encodeURIComponent(init.browserKey)}` : null,
    ].filter(Boolean);
    if (cookies.length) headers.set("Cookie", cookies.join("; "));
    if (init.csrf) headers.set("X-CSRF-Token", init.csrf);
    if (init.body) headers.set("Content-Type", "application/json");
    return app.request(`${ORIGIN}${path}`, { ...init, headers });
  };

  /** Links a browser the usual way: QR code approved in the app. */
  async function signInByQr(ua = SAFARI_MAC) {
    const created = await call("/api/auth/qr/challenges", { method: "POST", ua });
    const qrCookie = cookieValue(created.headers.get("Set-Cookie"), "__Host-gradey_qr")!;
    const challenge = await created.json();
    const qrSecret = new URL(challenge.qrPayload).searchParams.get("t")!;
    const inspect = await app.request(`${ORIGIN}/api/mobile/qr/inspect`, {
      method: "POST",
      headers: { Authorization: "Bearer user-a-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId: challenge.challengeId, qrSecret }),
    });
    expect(inspect.status).toBe(200);
    const approve = await app.request(`${ORIGIN}/api/mobile/qr/approve`, {
      method: "POST",
      headers: {
        Authorization: "Bearer user-a-jwt",
        "x-gradey-provider-session": "tokens-only-v1",
        "x-gradey-pairing-confirm": "code-v1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        challengeId: challenge.challengeId,
        qrSecret,
        provider: "bakalari",
        base_url: "https://bakalari.gymnazium.cz/",
        student_name: "Filip Bukovina",
        token_payload: {
          provider: "bakalari",
          baseURL: "https://bakalari.gymnazium.cz/",
          accessToken,
          refreshToken,
          tokenType: "Bearer",
          expiresAt: new Date(now.getTime() + 3600_000).toISOString(),
          webSessionEstablishedAt: now.toISOString(),
        },
      }),
    });
    expect(approve.status).toBe(200);
    const { confirmationCode } = await approve.json();
    const claim = await app.request(`${ORIGIN}/api/auth/qr/challenges/${challenge.challengeId}/claim`, {
      method: "POST",
      headers: { Origin: ORIGIN, "User-Agent": ua, Cookie: `__Host-gradey_qr=${encodeURIComponent(qrCookie)}` },
      body: JSON.stringify({ code: confirmationCode }),
    });
    expect(claim.status).toBe(200);
    const body = await claim.json();
    const setCookie = claim.headers.get("Set-Cookie");
    return {
      cookie: cookieValue(setCookie, "__Host-gradey_session")!,
      browserKey: cookieValue(setCookie, "__Host-gradey_browser")!,
      setCookie: setCookie ?? "",
      csrf: body.csrfToken as string,
      sessionId: body.session.id as string,
      ua,
    };
  }

  async function addPasskey(
    browser: { cookie: string; csrf: string },
    authenticator: SoftAuthenticator,
    ua = SAFARI_MAC,
  ) {
    const optionsRes = await call("/api/auth/passkeys/register/options", {
      method: "POST",
      ua,
      cookie: browser.cookie,
      csrf: browser.csrf,
    });
    expect(optionsRes.status).toBe(200);
    const { challengeId, options } = await optionsRes.json();
    const response = await authenticator.register(options, ORIGIN);
    return await call("/api/auth/passkeys/register", {
      method: "POST",
      ua,
      cookie: browser.cookie,
      csrf: browser.csrf,
      body: JSON.stringify({ challengeId, response }),
    });
  }

  async function passkeyLogin(
    authenticator: SoftAuthenticator,
    ua = SAFARI_MAC,
    tamper: { origin?: string; browserKey?: string } = {},
  ) {
    const optionsRes = await call("/api/auth/passkeys/login/options", { method: "POST", ua });
    expect(optionsRes.status).toBe(200);
    const { challengeId, options } = await optionsRes.json();
    const response = await authenticator.login(options, tamper.origin ?? ORIGIN);
    const res = await call("/api/auth/passkeys/login", {
      method: "POST",
      ua,
      browserKey: tamper.browserKey,
      body: JSON.stringify({ challengeId, response }),
    });
    return { res, challengeId, response };
  }

  async function devices() {
    const res = await app.request(`${ORIGIN}/api/mobile/devices`, {
      headers: { Authorization: "Bearer user-a-jwt" },
    });
    return (await res.json()).devices as Array<Record<string, unknown>>;
  }

  function sessionRow(id: string) {
    const db = new DatabaseSync(dbPath);
    try {
      return db.prepare("SELECT * FROM web_sessions WHERE id = ?").get(id) as Record<string, any>;
    } finally {
      db.close();
    }
  }

  return {
    app,
    call,
    signInByQr,
    addPasskey,
    passkeyLogin,
    devices,
    sessionRow,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    school: {
      get refreshCalls() {
        return refreshCalls;
      },
      signOut: () => {
        schoolSignedOut = true;
      },
    },
  };
}

describe("passkey sign-in for a browser linked by QR", () => {
  it("keeps the school tokens on sign-out and signs the same browser back in with the passkey", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");

    const status = await h.call("/api/auth/passkeys", { cookie: browser.cookie });
    expect(await status.json()).toEqual({ available: true, passkeys: [], schoolSignInReady: null });

    const added = await h.addPasskey(browser, authenticator);
    expect(added.status).toBe(200);
    const { passkey } = await added.json();
    expect(passkey.backedUp).toBe(true);
    expect(passkey.createdFrom).toBe("web");
    expect(passkey.thisBrowser).toBe(true);

    // The app's Linked Devices row says the browser has a passkey.
    let rows = await h.devices();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.osName).toBe("macOS · passkey");
    expect(rows[0]!.hasPasskey).toBe(true);

    const logout = await h.call("/api/auth/logout", {
      method: "POST",
      cookie: browser.cookie,
      csrf: browser.csrf,
      browserKey: browser.browserKey,
    });
    expect(await logout.json()).toEqual({ signedOut: true, passkeyKept: true });
    // Signing out keeps the browser key: it is how the passkey finds this browser.
    expect(cookieValue(logout.headers.get("Set-Cookie"), "__Host-gradey_browser")).toBe(browser.browserKey);

    // The old cookie no longer works, but the session sleeps with its tokens.
    const afterLogout = await h.call("/api/auth/session", { cookie: browser.cookie });
    expect((await afterLogout.json()).authenticated).toBe(false);
    const asleep = h.sessionRow(browser.sessionId);
    expect(asleep.revoked_at).toBeNull();
    expect(asleep.secret_id).toBeTruthy();
    rows = await h.devices();
    expect(rows.map((row) => row.id)).toEqual([browser.sessionId]);

    // Three days later the school tokens are stale; the passkey wakes the
    // session and the server refreshes them before letting the browser in.
    h.advance(3 * DAY_MS);
    const { res } = await h.passkeyLogin(authenticator, SAFARI_MAC, { browserKey: browser.browserKey });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.authenticated).toBe(true);
    expect(body.session.id).toBe(browser.sessionId);
    expect(h.school.refreshCalls).toBe(1);
    const cookie = cookieValue(res.headers.get("Set-Cookie"), "__Host-gradey_session")!;
    expect(cookie).not.toBe(browser.cookie);

    const profile = await h.call("/api/school/profile", { cookie });
    expect(profile.status).toBe(200);
    const session = await h.call("/api/auth/session", { cookie });
    expect((await session.json()).authenticated).toBe(true);
  });

  it("refuses a replayed challenge, another origin and another system", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(browser, authenticator)).status).toBe(200);

    const phishing = await h.passkeyLogin(authenticator, SAFARI_MAC, { origin: "https://gradey-login.example" });
    expect(phishing.res.status).toBe(401);
    expect((await phishing.res.json()).code).toBe("passkey_invalid");

    const first = await h.passkeyLogin(authenticator);
    expect(first.res.status).toBe(200);
    const replay = await h.call("/api/auth/passkeys/login", {
      method: "POST",
      body: JSON.stringify({ challengeId: first.challengeId, response: first.response }),
    });
    expect(replay.status).toBe(410);
    expect((await replay.json()).code).toBe("passkey_challenge_expired");

    // A synced passkey on the iPhone cannot take over a Mac browser's session,
    // and this server keeps no waiting school sign-in for a new browser.
    const iphone = await h.passkeyLogin(authenticator, SAFARI_IPHONE);
    expect(iphone.res.status).toBe(409);
    expect((await iphone.res.json()).code).toBe("passkey_no_browser");

    // Another browser on the same Mac can, and the session moves there.
    const chrome = await h.passkeyLogin(authenticator, CHROME_MAC);
    expect(chrome.res.status).toBe(200);
    expect(h.sessionRow(browser.sessionId).browser_name).toBe("Chrome");
  });

  it("deletes the browser's passkey when the app removes the browser", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(browser, authenticator)).status).toBe(200);

    const revoke = await h.app.request(`${ORIGIN}/api/mobile/devices/revoke`, {
      method: "POST",
      headers: { Authorization: "Bearer user-a-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: browser.sessionId }),
    });
    expect(revoke.status).toBe(200);
    expect(await h.devices()).toHaveLength(0);

    const { res } = await h.passkeyLogin(authenticator, SAFARI_MAC, { browserKey: browser.browserKey });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("passkey_unknown");

    const again = await h.signInByQr();
    const status = await h.call("/api/auth/passkeys", { cookie: again.cookie });
    expect((await status.json()).passkeys).toHaveLength(0);
  });

  it("a web passkey only brings back the browser session it was saved in, never a new one", async () => {
    const h = harness();
    const safari = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(safari, authenticator)).status).toBe(200);

    const chrome = await h.passkeyLogin(authenticator, CHROME_MAC);
    expect(chrome.res.status).toBe(200);
    expect((await chrome.res.json()).session.id).toBe(safari.sessionId);
    expect(await h.devices()).toHaveLength(1);

    const revoke = await h.app.request(`${ORIGIN}/api/mobile/devices/revoke`, {
      method: "POST",
      headers: { Authorization: "Bearer user-a-jwt", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: safari.sessionId }),
    });
    expect(revoke.status).toBe(200);

    const after = await h.passkeyLogin(authenticator, CHROME_MAC);
    expect(after.res.status).toBe(404);
    expect((await after.res.json()).code).toBe("passkey_unknown");
    expect(await h.devices()).toHaveLength(0);
  });

  it("deletes the passkeys of every browser when the app signs all browsers out", async () => {
    const h = harness();
    const safari = await h.signInByQr();
    const chrome = await h.signInByQr(CHROME_MAC);
    const first = await SoftAuthenticator.create("web.gradey.app");
    const second = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(safari, first)).status).toBe(200);
    expect((await h.addPasskey(chrome, second)).status).toBe(200);

    const revoke = await h.app.request(`${ORIGIN}/api/mobile/devices/revoke-all`, {
      method: "POST",
      headers: { Authorization: "Bearer user-a-jwt", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(revoke.status).toBe(200);

    for (const authenticator of [first, second]) {
      const { res } = await h.passkeyLogin(authenticator);
      expect(res.status).toBe(404);
    }
    const again = await h.signInByQr();
    const status = await h.call("/api/auth/passkeys", { cookie: again.cookie });
    expect((await status.json()).passkeys).toHaveLength(0);
  });

  it("puts an expired session with a passkey to sleep and wakes it within 90 days", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(browser, authenticator)).status).toBe(200);

    // Fifteen idle days: the cookie is past the 14-day idle limit.
    h.advance(15 * DAY_MS);
    const stale = await h.call("/api/auth/session", { cookie: browser.cookie });
    expect((await stale.json()).authenticated).toBe(false);
    const row = h.sessionRow(browser.sessionId);
    expect(row.revoked_at).toBeNull();
    expect(row.secret_id).toBeTruthy();
    expect((await h.devices())[0]!.osName).toBe("macOS · passkey");

    const { res } = await h.passkeyLogin(authenticator);
    expect(res.status).toBe(200);
  });

  it("ends the passkey after 90 unused days", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(browser, authenticator)).status).toBe(200);
    await h.call("/api/auth/logout", { method: "POST", cookie: browser.cookie, csrf: browser.csrf });

    h.advance(91 * DAY_MS);
    expect(await h.devices()).toHaveLength(0);
    const { res } = await h.passkeyLogin(authenticator);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("passkey_no_browser");
    expect(h.sessionRow(browser.sessionId).revoked_at).toBeTruthy();
    expect(h.sessionRow(browser.sessionId).secret_id).toBeNull();
  });

  it("tells the browser to use QR when the school signed the student out meanwhile", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(browser, authenticator)).status).toBe(200);
    await h.call("/api/auth/logout", { method: "POST", cookie: browser.cookie, csrf: browser.csrf });

    h.advance(2 * DAY_MS);
    h.school.signOut();
    const { res } = await h.passkeyLogin(authenticator);
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("provider_reauth_required");
    expect(res.headers.get("Set-Cookie") ?? "").not.toContain("__Host-gradey_session=");
    expect(h.sessionRow(browser.sessionId).revoked_at).toBeTruthy();
  });

  it("still revokes a browser without a passkey on sign-out", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const logout = await h.call("/api/auth/logout", {
      method: "POST",
      cookie: browser.cookie,
      csrf: browser.csrf,
    });
    expect(await logout.json()).toEqual({ signedOut: true, passkeyKept: false });
    const row = h.sessionRow(browser.sessionId);
    expect(row.revoked_at).toBeTruthy();
    expect(row.secret_id).toBeNull();
    expect(await h.devices()).toHaveLength(0);
  });

  it("removing the last passkey makes sign-out revoke again", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    const { passkey } = await (await h.addPasskey(browser, authenticator)).json();

    const csrfOnly = await h.call(`/api/auth/passkeys/${passkey.id}`, {
      method: "DELETE",
      cookie: browser.cookie,
    });
    expect(csrfOnly.status).toBe(403);

    const removed = await h.call(`/api/auth/passkeys/${passkey.id}`, {
      method: "DELETE",
      cookie: browser.cookie,
      csrf: browser.csrf,
    });
    expect(await removed.json()).toEqual({ deleted: true, credentialId: authenticator.id });
    expect((await h.devices())[0]!.osName).toBe("macOS");

    const logout = await h.call("/api/auth/logout", {
      method: "POST",
      cookie: browser.cookie,
      csrf: browser.csrf,
    });
    expect((await logout.json()).passkeyKept).toBe(false);
    const { res } = await h.passkeyLogin(authenticator);
    expect((await res.json()).code).toBe("passkey_unknown");
  });

  it("needs a signed-in browser and its CSRF token to add a passkey", async () => {
    const h = harness();
    const browser = await h.signInByQr();
    const noSession = await h.call("/api/auth/passkeys/register/options", { method: "POST" });
    expect(noSession.status).toBe(401);
    const noCsrf = await h.call("/api/auth/passkeys/register/options", {
      method: "POST",
      cookie: browser.cookie,
    });
    expect(noCsrf.status).toBe(403);
  });
  it("wakes any browser of the person with any of their passkeys", async () => {
    const h = harness();
    const safari = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    expect((await h.addPasskey(safari, authenticator)).status).toBe(200);

    // Chrome links by QR later and never saves a passkey of its own.
    const chrome = await h.signInByQr(CHROME_MAC);
    expect(chrome.setCookie).toMatch(/__Host-gradey_browser=[^;]+;[^,]*HttpOnly/i);
    const listed = await (await h.call("/api/auth/passkeys", { cookie: chrome.cookie, ua: CHROME_MAC })).json();
    expect(listed.passkeys).toHaveLength(1);
    expect(listed.passkeys[0]).toMatchObject({ createdFrom: "web", thisBrowser: false });

    // Signing out of Chrome keeps it asleep for the person's passkey.
    const logout = await h.call("/api/auth/logout", {
      method: "POST",
      ua: CHROME_MAC,
      cookie: chrome.cookie,
      csrf: chrome.csrf,
      browserKey: chrome.browserKey,
    });
    expect(await logout.json()).toEqual({ signedOut: true, passkeyKept: true });

    const { res } = await h.passkeyLogin(authenticator, CHROME_MAC, { browserKey: chrome.browserKey });
    expect(res.status).toBe(200);
    expect((await res.json()).session.id).toBe(chrome.sessionId);
    // Safari's own session was left alone.
    expect(h.sessionRow(safari.sessionId).browser_name).toBe("Safari");
  });

  it("gives the person one passkey handle and excludes the passkeys they have", async () => {
    const h = harness();
    const safari = await h.signInByQr();
    const authenticator = await SoftAuthenticator.create("web.gradey.app");
    const first = await (await h.call("/api/auth/passkeys/register/options", {
      method: "POST",
      cookie: safari.cookie,
      csrf: safari.csrf,
    })).json();
    expect((await h.call("/api/auth/passkeys/register", {
      method: "POST",
      cookie: safari.cookie,
      csrf: safari.csrf,
      body: JSON.stringify({ challengeId: first.challengeId, response: await authenticator.register(first.options, ORIGIN) }),
    })).status).toBe(200);

    const chrome = await h.signInByQr(CHROME_MAC);
    const second = await (await h.call("/api/auth/passkeys/register/options", {
      method: "POST",
      ua: CHROME_MAC,
      cookie: chrome.cookie,
      csrf: chrome.csrf,
    })).json();
    expect(second.options.user.id).toBe(first.options.user.id);
    expect(second.options.user.name).toBe("Filip Bukovina · Gradey");
    expect(second.options.excludeCredentials.map((c: { id: string }) => c.id)).toEqual([authenticator.id]);
  });
});
