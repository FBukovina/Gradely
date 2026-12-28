import { afterEach, describe, expect, it, vi } from "vitest";
import { SupabaseWebDeviceStore } from "../src/server/store.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SLEEPING_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-17T12:00:00.000Z");

function sleepingRow(): Record<string, unknown> {
  return {
    id: SLEEPING_ID,
    user_id: USER_ID,
    linked_account_id: null,
    provider: "bakalari",
    provider_user_id: null,
    base_url: "https://skola.example.cz",
    student_name: "Jan Novák",
    class_name: "3.A",
    school_name: "Gymnázium",
    session_token_hash: "hash",
    previous_session_token_hash: null,
    previous_token_grace_until: null,
    csrf_token_hash: "csrf",
    user_agent_family: "safari:macos",
    browser_name: "Safari",
    os_name: "macOS",
    device_label: "Safari on macOS",
    created_at: "2026-12-01T10:00:00.000Z",
    last_active_at: "2026-12-17T11:00:00.000Z",
    rotated_at: "2026-12-17T11:00:00.000Z",
    // Signed out with a passkey: the session token is dead, the passkey can wake it.
    expires_at: "2026-12-17T11:00:00.000Z",
    passkey_until: "2027-01-16T11:00:00.000Z",
    revoked_at: null,
    revoke_reason: null,
  };
}

function fakeSupabase() {
  const requests: Array<{ url: URL; method: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url, method, body });
    const payload = url.pathname.endsWith("/rpc/revoke_web_session") ? true : [sleepingRow()];
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  const store = new SupabaseWebDeviceStore(
    "https://project.supabase.co",
    "service-role-key",
    "provider-secret-key-with-more-than-32-characters",
  );
  return { store, requests };
}

describe("SupabaseWebDeviceStore linked devices", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists sessions a passkey can still wake, like the gateway and SQLite stores", async () => {
    const { store, requests } = fakeSupabase();
    const devices = await store.listDevicesForUser({ userId: USER_ID }, NOW);

    const query = requests[0]!.url.searchParams;
    expect(query.get("or")).toBe(
      `(expires_at.gt."${NOW.toISOString()}",passkey_until.gt."${NOW.toISOString()}")`,
    );
    expect(query.has("expires_at")).toBe(false);
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      id: SLEEPING_ID,
      hasPasskey: true,
      expiresAt: "2027-01-16T11:00:00.000Z",
      osName: "macOS · passkey",
    });
  });

  it("revokes a sleeping session from the phone", async () => {
    const { store, requests } = fakeSupabase();
    const [device] = await store.listDevicesForUser({ userId: USER_ID }, NOW);
    const revoked = await store.revokeSessionForUser({ userId: USER_ID }, device!.id, "mobile_revoked", NOW);

    expect(revoked).toBe(true);
    const rpc = requests.at(-1)!;
    expect(rpc.url.pathname).toBe("/rest/v1/rpc/revoke_web_session");
    expect(rpc.body).toEqual({ p_user_id: USER_ID, p_session_id: SLEEPING_ID, p_reason: "mobile_revoked" });
  });
});
