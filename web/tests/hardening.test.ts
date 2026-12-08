import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SqliteWebDeviceStore, type WebDeviceStore } from "../src/server/store.ts";

const MASTER_KEY = "test-master-encryption-key-with-more-than-32-chars!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const ORIGIN = "https://web.gradey.app";

function harness(override: (store: SqliteWebDeviceStore) => Partial<WebDeviceStore> = () => ({})) {
  const dir = mkdtempSync(join(tmpdir(), "gradey-web-hardening-"));
  const store = new SqliteWebDeviceStore(join(dir, "test.sqlite"), MASTER_KEY);
  const overrides = override(store);
  const proxied = new Proxy(store, {
    get(target, property, receiver) {
      if (property in overrides) return (overrides as Record<PropertyKey, unknown>)[property];
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as WebDeviceStore;
  const app = createGradeyWebApp({
    store: proxied,
    csrfSecret: CSRF_KEY,
    forceSecureCookies: true,
    allowedOrigins: [ORIGIN],
    verifyMobileToken: async () => null,
  });
  return { app, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("Gradey for Web — hardening", () => {
  it("ignores session cookies without the __Host- prefix over HTTPS", async () => {
    const presented: Array<string | undefined> = [];
    const h = harness(() => ({
      authenticateWebSession: async (params: { sessionToken: string | undefined }) => {
        presented.push(params.sessionToken);
        return null;
      },
    }));
    try {
      const planted = await h.app.request(`${ORIGIN}/api/auth/session`, {
        headers: { cookie: "gradey_session=planted-by-a-sibling-subdomain" },
      });
      expect((await planted.json()).authenticated).toBe(false);
      expect(presented).toEqual([]);

      await h.app.request(`${ORIGIN}/api/auth/session`, {
        headers: { cookie: "__Host-gradey_session=real-cookie" },
      });
      expect(presented).toEqual(["real-cookie"]);
    } finally {
      h.cleanup();
    }
  });

  it("does not return internal error text to the browser", async () => {
    const h = harness(() => ({
      createChallenge: async () => {
        throw new Error('relation "web_pairing_challenges" does not exist');
      },
    }));
    try {
      const res = await h.app.request(`${ORIGIN}/api/auth/qr/challenges`, {
        method: "POST",
        headers: { origin: ORIGIN, "x-gradey-client": "web-v1", "content-type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("web_pairing_challenges");
      expect(JSON.parse(text)).toEqual({ error: "Internal server error" });
    } finally {
      h.cleanup();
    }
  });
});
