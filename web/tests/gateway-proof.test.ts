import { describe, expect, it } from "vitest";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SupabaseEdgeWebDeviceStore, type StoredWebSession } from "../src/server/store.ts";

const GATEWAY_SECRET = "gateway-secret-with-more-than-32-characters!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ASSERTION = "signed-by-the-gateway.mac";

function sessionRecord(): StoredWebSession {
  const now = "2026-12-09T10:00:00.000Z";
  return {
    id: SESSION_ID,
    userId: USER_ID,
    linkedAccountId: null,
    provider: "bakalari",
    providerUserId: null,
    baseURL: "https://skola.example.cz",
    studentName: "Jan Novák",
    className: "3.A",
    schoolName: "Gymnázium",
    sessionTokenHash: "hash",
    previousSessionTokenHash: null,
    previousTokenGraceUntil: null,
    csrfTokenHash: "csrf",
    userAgentFamily: "safari:macos",
    browserName: "Safari",
    osName: "macOS",
    deviceLabel: "Safari on macOS",
    createdAt: now,
    lastActiveAt: now,
    rotatedAt: now,
    expiresAt: "2027-01-08T10:00:00.000Z",
    revokedAt: null,
    revokeReason: null,
    gatewayAssertion: ASSERTION,
  };
}

/** A gateway stand-in that records every call the store makes. */
function fakeGateway() {
  const calls: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push(body);
    const responses: Record<string, unknown> = {
      "authenticate-session": { result: { record: sessionRecord() } },
      "read-secret": { secret: { provider: "bakalari", accessToken: "a" } },
      "update-secret": { updated: true },
      "touch-session": { ok: true },
      "rotate-connector-refresh": { rotated: true },
      "revoke-session": { revoked: true },
      "list-user-devices": { devices: [] },
      "revoke-user-session": { revoked: true },
      "revoke-all-user-sessions": { revokedCount: 0 },
      "export-user-data": { exportPayload: {} },
    };
    return new Response(JSON.stringify(responses[String(body.action)] ?? {}), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const store = new SupabaseEdgeWebDeviceStore(
    "https://project.supabase.co",
    "anon-key",
    GATEWAY_SECRET,
    fetchImpl,
  );
  return { store, calls, last: () => calls.at(-1) ?? {} };
}

describe("gateway store proofs", () => {
  it("proves every session call with the assertion the gateway signed", async () => {
    const { store, calls } = fakeGateway();
    const auth = await store.authenticateWebSession({
      sessionToken: "cookie-token",
      userAgentFamily: "safari:macos",
    });
    const record = auth!.record;
    expect(record.gatewayAssertion).toBe(ASSERTION);

    await store.readSessionProviderSecret(record);
    await store.updateSessionProviderSecret(record, { provider: "bakalari", accessToken: "b" });
    await store.touchSessionActivity(record);
    await store.rotateConnectorRefreshToken(record, { presentedJtiHash: null, nextJtiHash: "a".repeat(64) });
    await store.exportUserData(record);
    await store.revokeSessionByBrowser(record, "browser_logout");

    const sessionCalls = calls.filter((c) => c.action !== "authenticate-session");
    expect(sessionCalls.map((c) => c.action)).toEqual([
      "read-secret",
      "update-secret",
      "touch-session",
      "rotate-connector-refresh",
      "export-user-data",
      "revoke-session",
    ]);
    for (const call of sessionCalls) {
      expect(call.assertion).toBe(ASSERTION);
      expect(call.userId).toBeUndefined();
      expect(call.sessionId).toBeUndefined();
    }
  });

  it("names the device to revoke separately from who is asking", async () => {
    const { store, last } = fakeGateway();
    await store.revokeSessionForUser(
      { userId: USER_ID, session: sessionRecord() },
      "33333333-3333-4333-8333-333333333333",
    );
    expect(last()).toMatchObject({
      action: "revoke-user-session",
      assertion: ASSERTION,
      targetSessionId: "33333333-3333-4333-8333-333333333333",
    });
  });

  it("forwards the app's Gradey ID token from the mobile routes", async () => {
    const { store, last } = fakeGateway();
    const app = createGradeyWebApp({
      store,
      csrfSecret: CSRF_KEY,
      forceSecureCookies: true,
      allowedOrigins: ["https://gradey.openside.tech"],
      verifyMobileToken: async (token) => (token === "mobile-jwt" ? { userId: USER_ID } : null),
    });

    const response = await app.request("https://gradey.openside.tech/api/mobile/devices", {
      headers: { Authorization: "Bearer mobile-jwt" },
    });
    expect(response.status).toBe(200);
    expect(last()).toMatchObject({ action: "list-user-devices", mobileAccessToken: "mobile-jwt" });
    expect(last().assertion).toBeUndefined();
    expect(last().userId).toBeUndefined();
  });
});
