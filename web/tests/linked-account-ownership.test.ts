import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGradeyWebApp } from "../src/server/app.ts";
import { SqliteWebDeviceStore, SupabaseWebDeviceStore } from "../src/server/store.ts";

const MASTER_KEY = "test-master-encryption-key-with-more-than-32-chars!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const ORIGIN = "https://web.gradey.app";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACCOUNT_OF_A = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
const ACCOUNT_OF_B = "b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1";

const tokenPayload = {
  provider: "bakalari",
  baseURL: "https://bakalari.gymnazium.cz/",
  accessToken: "web-access-token",
  refreshToken: "web-refresh-token",
  tokenType: "Bearer",
  expiresAt: "2026-12-09T11:00:00.000Z",
  webSessionEstablishedAt: "2026-12-09T10:00:05.000Z",
};

type Op = { table: string; action: string; payload?: any; filters: Record<string, unknown> };

function fakeSupabase() {
  const ops: Op[] = [];
  const linkedAccounts = [
    { id: ACCOUNT_OF_A, user_id: USER_A },
    { id: ACCOUNT_OF_B, user_id: USER_B },
  ];
  const resolve = (op: Op) => {
    if (op.table === "linked_accounts") {
      const row = linkedAccounts.find(
        (r) => r.id === op.filters.id && r.user_id === op.filters.user_id,
      );
      return { data: row ? { id: row.id } : null, error: null };
    }
    if (op.table === "web_sessions" && op.action === "insert") {
      const now = "2026-12-09T10:00:00.000Z";
      return {
        data: { id: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0", created_at: now, last_active_at: now, rotated_at: now, ...op.payload },
        error: null,
      };
    }
    if (op.table === "web_pairing_challenges") return { data: { id: op.filters.id }, error: null };
    return { data: null, error: null };
  };
  const from = (table: string) => {
    const op: Op = { table, action: "select", filters: {} };
    ops.push(op);
    const builder: any = {
      select: () => builder,
      in: () => builder,
      eq: (column: string, value: unknown) => {
        op.filters[column] = value;
        return builder;
      },
      insert: (payload: unknown) => {
        op.action = "insert";
        op.payload = payload;
        return builder;
      },
      update: (payload: unknown) => {
        op.action = "update";
        op.payload = payload;
        return builder;
      },
      single: async () => resolve(op),
      maybeSingle: async () => resolve(op),
      then: (onFulfilled: any, onRejected: any) =>
        Promise.resolve(resolve(op)).then(onFulfilled, onRejected),
    };
    return builder;
  };
  return {
    ops,
    client: { from, rpc: async () => ({ data: "secret-id", error: null }) },
  };
}

function supabaseStoreFor(userId: string) {
  const store = new SupabaseWebDeviceStore("https://example.supabase.co", "service-role", MASTER_KEY);
  const fake = fakeSupabase();
  (store as any).supabase = fake.client;
  (store as any).verifyChallengeSecret = async () => ({
    id: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0",
    status: "scanned",
    scannerUserId: userId,
    userAgentFamily: "safari",
    browserName: "Safari",
    osName: "macOS",
    deviceLabel: "Safari · macOS",
    expiresAt: "2026-12-09T10:01:00.000Z",
  });
  return { store, ops: fake.ops };
}

async function approveWithSupabaseStore(userId: string, linkedAccountId: string | null) {
  const { store, ops } = supabaseStoreFor(userId);
  const device = await store.approveChallengeFromMobile({
    challengeId: "d0d0d0d0-d0d0-4d0d-8d0d-d0d0d0d0d0d0",
    qrSecret: "qr-secret",
    userId,
    linkedAccountId,
    provider: "bakalari",
    baseURL: "https://bakalari.gymnazium.cz/",
    studentName: "Mallory",
    tokenPayload,
  });
  const session = ops.find((o) => o.table === "web_sessions" && o.action === "insert")!;
  const audit = ops.find((o) => o.table === "account_audit_logs" && o.action === "insert")!;
  return { device, session: session.payload, audit: audit.payload };
}

describe("QR approval linked_account_id ownership", () => {
  it("Supabase store drops another user's linked account from the session and audit log", async () => {
    const { session, audit } = await approveWithSupabaseStore(USER_B, ACCOUNT_OF_A);
    expect(session.user_id).toBe(USER_B);
    expect(session.linked_account_id).toBeNull();
    expect(audit.linked_account_id).toBeNull();
  });

  it("Supabase store keeps the caller's own linked account", async () => {
    const { session, audit } = await approveWithSupabaseStore(USER_B, ACCOUNT_OF_B);
    expect(session.linked_account_id).toBe(ACCOUNT_OF_B);
    expect(audit.linked_account_id).toBe(ACCOUNT_OF_B);
  });

  it("Supabase store ignores a malformed linked account id without querying", async () => {
    const { store, ops } = supabaseStoreFor(USER_B);
    expect(await (store as any).ownedLinkedAccountId(USER_B, "not-a-uuid")).toBeNull();
    expect(ops.some((o) => o.table === "linked_accounts")).toBe(false);
  });

  it("SQLite store never stores a client-supplied linked account", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gradey-web-linked-"));
    try {
      const store = new SqliteWebDeviceStore(join(dir, "test.sqlite"), MASTER_KEY);
      const app = createGradeyWebApp({
        store,
        csrfSecret: CSRF_KEY,
        forceSecureCookies: true,
        allowedOrigins: [ORIGIN],
        verifyMobileToken: async (token) =>
          token === "mobile-jwt-b" ? { userId: USER_B, email: "mallory@example.cz" } : null,
      });
      const createRes = await app.request(`${ORIGIN}/api/auth/qr/challenges`, {
        method: "POST",
        headers: { Origin: ORIGIN, "User-Agent": UA },
      });
      const { challengeId, qrPayload } = await createRes.json();
      const qrSecret = new URL(qrPayload).searchParams.get("t")!;
      const mobileHeaders = { Authorization: "Bearer mobile-jwt-b", "Content-Type": "application/json" };
      await app.request(`${ORIGIN}/api/mobile/qr/inspect`, {
        method: "POST",
        headers: mobileHeaders,
        body: JSON.stringify({ challengeId, qrSecret }),
      });
      const approveRes = await app.request(`${ORIGIN}/api/mobile/qr/approve`, {
        method: "POST",
        headers: {
          ...mobileHeaders,
          "x-gradey-provider-session": "tokens-only-v1",
          "x-gradey-pairing-confirm": "code-v1",
        },
        body: JSON.stringify({
          challengeId,
          qrSecret,
          linked_account_id: ACCOUNT_OF_A,
          provider: "bakalari",
          base_url: "https://bakalari.gymnazium.cz/",
          student_name: "Mallory",
          token_payload: tokenPayload,
        }),
      });
      expect(approveRes.status).toBe(200);
      const rows = (store as any).db
        .prepare("SELECT user_id, linked_account_id FROM web_sessions")
        .all() as Array<{ user_id: string; linked_account_id: string | null }>;
      expect(rows).toEqual([{ user_id: USER_B, linked_account_id: null }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
