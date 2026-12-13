import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SqliteWebDeviceStore } from "../src/server/store.ts";

const MASTER_KEY = "test-master-encryption-key-with-more-than-32-chars!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const ORIGIN = "https://web.gradey.app";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const USER_ID = "11111111-1111-4111-8111-111111111111";

function harness() {
  let now = new Date("2026-12-09T10:00:00.000Z");
  const dir = mkdtempSync(join(tmpdir(), "gradey-web-code-"));
  const store = new SqliteWebDeviceStore(join(dir, "test.sqlite"), MASTER_KEY);
  const app = createGradeyWebApp({
    store,
    csrfSecret: CSRF_KEY,
    forceSecureCookies: true,
    allowedOrigins: [ORIGIN],
    now: () => now,
    verifyMobileToken: async (token) =>
      token === "mobile-jwt" ? { userId: USER_ID, email: "jan@example.cz" } : null,
  });
  return {
    app,
    store,
    advanceMs(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

type Harness = ReturnType<typeof harness>;

/** Creates a challenge in the browser, scans it and approves it from the app. */
async function approve(h: Harness, withCode: boolean) {
  const createRes = await h.app.request(`${ORIGIN}/api/auth/qr/challenges`, {
    method: "POST",
    headers: { Origin: ORIGIN, "User-Agent": UA },
  });
  const cookie = /__Host-gradey_qr=([^;]+)/.exec(createRes.headers.get("Set-Cookie") ?? "")![1];
  const { challengeId, qrPayload } = await createRes.json();
  const qrSecret = new URL(qrPayload).searchParams.get("t")!;
  const mobileHeaders = {
    Authorization: "Bearer mobile-jwt",
    "Content-Type": "application/json",
  };
  await h.app.request(`${ORIGIN}/api/mobile/qr/inspect`, {
    method: "POST",
    headers: mobileHeaders,
    body: JSON.stringify({ challengeId, qrSecret }),
  });
  const approveRes = await h.app.request(`${ORIGIN}/api/mobile/qr/approve`, {
    method: "POST",
    headers: {
      ...mobileHeaders,
      "x-gradey-provider-session": "tokens-only-v1",
      ...(withCode ? { "x-gradey-pairing-confirm": "code-v1" } : {}),
    },
    body: JSON.stringify({
      challengeId,
      qrSecret,
      provider: "bakalari",
      base_url: "https://bakalari.gymnazium.cz/",
      student_name: "Jan Novák",
      token_payload: {
        provider: "bakalari",
        baseURL: "https://bakalari.gymnazium.cz/",
        accessToken: "web-access-token",
        refreshToken: "web-refresh-token",
        tokenType: "Bearer",
        expiresAt: "2026-12-09T11:00:00.000Z",
        webSessionEstablishedAt: "2026-12-09T10:00:05.000Z",
      },
    }),
  });
  if (withCode) expect(approveRes.status).toBe(200);
  const approved = await approveRes.json();
  const claim = (code?: string) =>
    h.app.request(`${ORIGIN}/api/auth/qr/challenges/${challengeId}/claim`, {
      method: "POST",
      headers: {
        Origin: ORIGIN,
        "User-Agent": UA,
        "Content-Type": "application/json",
        Cookie: `__Host-gradey_qr=${cookie}`,
      },
      body: JSON.stringify(code ? { code } : {}),
    });
  const status = async () =>
    (
      await h.app.request(`${ORIGIN}/api/auth/qr/challenges/${challengeId}/status`, {
        headers: { Cookie: `__Host-gradey_qr=${cookie}` },
      })
    ).json();
  return { approvedRes: approveRes, approved, claim, status };
}

function wrongCode(right: string): string {
  return right === "000000" ? "000001" : "000000";
}

describe("QR pairing confirmation code", () => {
  it("hands the session over only to a browser that sends the code shown in the app", async () => {
    const h = harness();
    try {
      const { approved, claim, status } = await approve(h, true);
      expect(approved.confirmationCode).toMatch(/^\d{6}$/);
      expect(approved.device.confirmationCode).toBeUndefined();
      expect(await status()).toMatchObject({ status: "approved", requiresCode: true });

      const withoutCode = await claim();
      expect(withoutCode.status).toBe(409);
      expect((await withoutCode.json()).code).toBe("confirmation_code_required");

      const wrong = await claim(wrongCode(approved.confirmationCode));
      expect(wrong.status).toBe(403);
      expect((await wrong.json()).code).toBe("confirmation_code_invalid");
      expect(wrong.headers.get("Set-Cookie") ?? "").not.toContain("gradey_session");

      // The approver has longer than the 60 s QR lifetime to type the code.
      h.advanceMs(120_000);
      const right = await claim(approved.confirmationCode);
      expect(right.status).toBe(200);
      expect(right.headers.get("Set-Cookie")).toContain("__Host-gradey_session=");
    } finally {
      h.cleanup();
    }
  });

  it("revokes the session after five wrong codes, even if the right one follows", async () => {
    const h = harness();
    try {
      const { approved, claim } = await approve(h, true);
      const bad = wrongCode(approved.confirmationCode);
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        expect((await claim(bad)).status).toBe(403);
      }
      const locked = await claim(bad);
      expect(locked.status).toBe(410);
      expect((await locked.json()).code).toBe("confirmation_code_locked");

      expect((await claim(approved.confirmationCode)).status).not.toBe(200);
      expect(await h.store.listDevicesForUser({ userId: USER_ID })).toHaveLength(0);
    } finally {
      h.cleanup();
    }
  });

  it("stops accepting the code once it has expired", async () => {
    const h = harness();
    try {
      const { approved, claim } = await approve(h, true);
      h.advanceMs(6 * 60_000);
      expect((await claim(approved.confirmationCode)).status).toBe(410);
    } finally {
      h.cleanup();
    }
  });

  it("refuses apps that cannot show a code, so no session is approved", async () => {
    const h = harness();
    try {
      const { approvedRes, claim, status } = await approve(h, false);
      expect(approvedRes.status).toBe(426);
      expect(await status()).toMatchObject({ status: "scanned" });
      expect((await claim()).status).not.toBe(200);
    } finally {
      h.cleanup();
    }
  });
});
