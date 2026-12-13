import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SchoolProviderProxy } from "../src/server/schoolClient.ts";
import { SqliteWebDeviceStore } from "../src/server/store.ts";

const MASTER_KEY = "test-master-encryption-key-with-more-than-32-chars!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const ORIGIN = "https://web.gradey.app";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const USER_ID = "11111111-1111-4111-8111-111111111111";

/** Bakaláři with single-use refresh tokens and a slow token response. */
function slowRotatingBakalari() {
  let refreshToken = "rt-1";
  let accessToken = "at-expired";
  let generation = 1;
  let rejectedRefreshes = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/api/login") {
      const presented = new URLSearchParams(init?.body?.toString() ?? "").get("refresh_token");
      if (presented !== refreshToken) {
        rejectedRefreshes += 1;
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      generation += 1;
      refreshToken = `rt-${generation}`;
      accessToken = `at-${generation}`;
      const body = { access_token: accessToken, refresh_token: refreshToken, token_type: "Bearer", expires_in: 3600 };
      await new Promise((resolve) => setTimeout(resolve, 60));
      return Response.json(body);
    }
    if (new Headers(init?.headers).get("Authorization") !== `Bearer ${accessToken}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    if (url.pathname === "/api/3/marks") return Response.json({ Subjects: [] });
    return new Response("Not Found", { status: 404 });
  };
  return { fetchImpl, rejected: () => rejectedRefreshes };
}

async function linkBrowser(dir: string) {
  const store = new SqliteWebDeviceStore(join(dir, "test.sqlite"), MASTER_KEY);
  const now = new Date("2026-12-09T10:00:00.000Z");
  const app = createGradeyWebApp({
    store,
    csrfSecret: CSRF_KEY,
    forceSecureCookies: true,
    allowedOrigins: [ORIGIN],
    now: () => now,
    verifyMobileToken: async (token) => (token === "mobile-jwt" ? { userId: USER_ID } : null),
  });
  const created = await app.request(`${ORIGIN}/api/auth/qr/challenges`, {
    method: "POST",
    headers: { Origin: ORIGIN, "User-Agent": UA },
  });
  const pairingCookie = /__Host-gradey_qr=([^;]+)/.exec(created.headers.get("Set-Cookie") ?? "")![1];
  const { challengeId, qrPayload } = (await created.json()) as Record<string, string>;
  const qrSecret = new URL(qrPayload!).searchParams.get("t")!;
  const mobile = { Authorization: "Bearer mobile-jwt", "Content-Type": "application/json" };
  await app.request(`${ORIGIN}/api/mobile/qr/inspect`, {
    method: "POST",
    headers: mobile,
    body: JSON.stringify({ challengeId, qrSecret }),
  });
  const approved = await app.request(`${ORIGIN}/api/mobile/qr/approve`, {
    method: "POST",
    headers: { ...mobile, "x-gradey-provider-session": "tokens-only-v1", "x-gradey-pairing-confirm": "code-v1" },
    body: JSON.stringify({
      challengeId,
      qrSecret,
      provider: "bakalari",
      base_url: "https://bakalari.gymnazium.cz/",
      student_name: "Jan Novák",
      token_payload: {
        provider: "bakalari",
        baseURL: "https://bakalari.gymnazium.cz/",
        accessToken: "at-expired",
        refreshToken: "rt-1",
        tokenType: "Bearer",
        expiresAt: "2026-12-09T09:00:00.000Z",
        webSessionEstablishedAt: "2026-12-09T08:00:05.000Z",
      },
    }),
  });
  expect(approved.status).toBe(200);
  const { confirmationCode } = await approved.json();
  const claimed = await app.request(`${ORIGIN}/api/auth/qr/challenges/${challengeId}/claim`, {
    method: "POST",
    headers: { Origin: ORIGIN, "User-Agent": UA, "Content-Type": "application/json", Cookie: `__Host-gradey_qr=${pairingCookie}` },
    body: JSON.stringify({ code: confirmationCode }),
  });
  const sessionToken = /__Host-gradey_session=([^;]+)/.exec(claimed.headers.get("Set-Cookie") ?? "")![1]!;
  const auth = await store.authenticateWebSession({ sessionToken, userAgentFamily: "safari:macos", now });
  return { store, session: auth!.record, now };
}

describe("Bakaláři refresh across server instances", () => {
  it("keeps the session when another instance redeemed the same refresh token first", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gradey-refresh-race-"));
    try {
      const { store, session, now } = await linkBrowser(dir);
      const school = slowRotatingBakalari();
      // Two instances: each has its own in-memory refresh lock.
      const first = new SchoolProviderProxy(store, school.fetchImpl, [20, 50, 100]);
      const second = new SchoolProviderProxy(store, school.fetchImpl, [20, 50, 100]);

      const firstCall = first.fetchMarks(session, now);
      await new Promise((resolve) => setTimeout(resolve, 10));
      const secondCall = second.fetchMarks(session, now);
      await expect(Promise.all([firstCall, secondCall])).resolves.toHaveLength(2);

      expect(school.rejected()).toBe(1);
      const stillActive = await store.listDevicesForUser({ userId: USER_ID }, now);
      expect(stillActive).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still ends the session when the school rejects a refresh token nobody else redeemed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gradey-refresh-race-"));
    try {
      const { store, session, now } = await linkBrowser(dir);
      const rejecting: typeof fetch = async () =>
        new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      const proxy = new SchoolProviderProxy(store, rejecting, [5, 5]);
      await expect(proxy.fetchMarks(session, now)).rejects.toThrow();
      expect(await store.listDevicesForUser({ userId: USER_ID }, now)).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops reading oversized token and marks responses from a school server", async () => {
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
          },
        }),
      );
    const dir = mkdtempSync(join(tmpdir(), "gradey-refresh-race-"));
    try {
      const { store, session, now } = await linkBrowser(dir);
      const endlessTokens = new SchoolProviderProxy(store, async () => endless(), [5]);
      await expect(endlessTokens.fetchMarks(session, now)).rejects.toThrow("provider_response_too_large");

      const endlessMarks: typeof fetch = async (input) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        if (url.pathname === "/api/login") {
          return Response.json({ access_token: "at-2", refresh_token: "rt-2", token_type: "Bearer", expires_in: 3600 });
        }
        return endless();
      };
      const proxy = new SchoolProviderProxy(store, endlessMarks, [5]);
      await expect(proxy.fetchMarks(session, now)).rejects.toThrow("provider_response_too_large");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
