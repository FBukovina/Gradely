import { describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { createGradeyWebApp } from "../src/server/app.ts";
import { createProductionApp } from "../src/server/config.ts";
import { SchoolProviderProxy } from "../src/server/schoolClient.ts";
import { SqliteWebDeviceStore } from "../src/server/store.ts";
import { ConnectorKeys, GEMINI_CUSTOM_APPS, parseGeminiRedirectUris, REFRESH_TOKEN_TTL_MS } from "../src/server/connector/tokens.ts";
import type { ReviewOptions } from "../src/server/connector/review.ts";

const MASTER_KEY = "test-master-encryption-key-with-more-than-32-chars!!";
const CSRF_KEY = "test-csrf-hmac-secret-key-with-more-than-32-chars!!";
const ORIGIN = "https://web.gradey.app";
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const MCP_ACCEPT = "application/json, text/event-stream";

function fakeBakalari(): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (new Headers(init?.headers).get("Authorization") !== "Bearer bak-access") {
      return new Response("Unauthorized", { status: 401 });
    }
    switch (url.pathname) {
      case "/api/3/user":
        return Response.json({
          UserUID: "S-42",
          FullName: "Jan Novák",
          Class: { Id: "4A", Abbrev: "4.A", Name: "4.A" },
          SchoolOrganizationName: "Gymnázium Praha",
          UserType: "student",
          UserTypeText: "Žák",
          StudyYear: 4,
        });
      case "/api/3/marks":
        return Response.json({
          Subjects: [
            {
              Subject: { Id: "MAT", Abbrev: "M", Name: "Matematika" },
              AverageText: "1,50",
              PointsOnly: false,
              MarkPredictionEnabled: true,
              Marks: [
                { Id: "m2", MarkDate: "2026-11-10T00:00:00+01:00", Caption: "Malý test", MarkText: "3", Type: "X", Weight: 1, SubjectId: "MAT", IsPoints: false },
                { Id: "m1", MarkDate: "2026-11-20T00:00:00+01:00", Caption: "Čtvrtletka", MarkText: "1", Type: "X", Weight: 3, SubjectId: "MAT", IsPoints: false },
              ],
            },
            {
              Subject: { Id: "CJL", Abbrev: "Čj", Name: "Český jazyk" },
              AverageText: "2,00",
              PointsOnly: false,
              MarkPredictionEnabled: true,
              Marks: [
                { Id: "c1", MarkDate: "2026-11-12T00:00:00+01:00", Caption: "Diktát", MarkText: "2", Type: "X", Weight: 2, SubjectId: "CJL", IsPoints: false },
              ],
            },
          ],
        });
      case "/api/3/absence/student":
        return Response.json({
          PercentageThreshold: 0.25,
          Absences: [{ Date: "2026-11-18T00:00:00+01:00", Unsolved: 0, Ok: 4, Missed: 0, Late: 1, Soon: 0, School: 0, DistanceTeaching: 0 }],
          AbsencesPerSubject: [{ SubjectName: "Matematika", LessonsCount: 40, Base: 9, Late: 1, Soon: 0, School: 0, DistanceTeaching: 0 }],
        });
      case "/api/3/timetable/actual":
        return Response.json({
          Hours: [{ Id: 1, Caption: "1", BeginTime: "08:00", EndTime: "08:45" }],
          Subjects: [{ Id: "6", Abbrev: "M", Name: "Matematika" }],
          Teachers: [{ Id: "U12", Abbrev: "Nov", Name: "Mgr. Novák" }],
          Rooms: [{ Id: "R1", Abbrev: "204", Name: "Učebna 204" }],
          Groups: [],
          Cycles: [],
          Days: [
            {
              DayOfWeek: 3,
              Date: "2026-11-25T00:00:00+01:00",
              DayType: "WorkDay",
              DayDescription: "",
              Atoms: [{ HourId: 1, SubjectId: "6", TeacherId: "U12", RoomId: "R1", GroupIds: [], CycleIds: [], HomeworkIds: [], Theme: "Derivace" }],
            },
          ],
        });
      case "/api/3/homeworks":
        return Response.json({
          Homeworks: [
            {
              ID: "hw-1",
              DateStart: "2026-11-24T00:00:00+01:00",
              DateEnd: "2026-11-26T00:00:00+01:00",
              Content: "Příklady 4–9",
              Done: false,
              Closed: false,
              Electronic: false,
              Subject: { Id: "MAT", Abbrev: "M", Name: "Matematika" },
              Teacher: { Id: "U12", Abbrev: "Nov", Name: "Mgr. Novák" },
              Attachments: [],
            },
          ],
        });
      default:
        return new Response("Not Found", { status: 404 });
    }
  };
}

function harness(
  allowedUserIds: string[] | "all" = [USER_ID],
  bakalari: typeof fetch = fakeBakalari(),
  review?: ReviewOptions,
  geminiProjects?: string[],
  otherOrigins?: string[],
) {
  let now = new Date("2026-11-25T07:00:00.000Z");
  const dir = mkdtempSync(join(tmpdir(), "gradey-connector-"));
  const store = new SqliteWebDeviceStore(join(dir, "test.sqlite"), MASTER_KEY);
  const app = createGradeyWebApp({
    store,
    csrfSecret: CSRF_KEY,
    schoolProxy: new SchoolProviderProxy(store, bakalari),
    forceSecureCookies: true,
    allowedOrigins: [ORIGIN],
    now: () => now,
    verifyMobileToken: async (token) => (token === "mobile-jwt" ? { userId: USER_ID } : null),
    connector: { publicOrigin: ORIGIN, otherOrigins, allowedUserIds, review, geminiProjects },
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

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function register(h: Harness, metadata: Record<string, unknown> = {}) {
  const res = await h.app.request(`${ORIGIN}/api/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "ChatGPT",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      ...metadata,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as Record<string, any>;
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const url = new URL(`${ORIGIN}/api/oauth/authorize`);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    resource: `${ORIGIN}/mcp`,
    scope: "school:read",
    ...extra,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

const CHATGPT = { redirect: REDIRECT, name: "ChatGPT", host: "chatgpt.com" };

/**
 * A school that hides absence per subject: Wednesdays have maths and Czech,
 * 18 November was missed in full, 11 November only in part.
 */
function schoolHidingSubjectAbsence(timetableRequests: string[]): typeof fetch {
  const base = fakeBakalari();
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.pathname === "/api/3/absence/student") {
      return Response.json({
        PercentageThreshold: 0.25,
        Absences: [
          { Date: "2026-11-18T00:00:00+01:00", Unsolved: 0, Ok: 2, Missed: 0, Late: 0, Soon: 0, School: 0, DistanceTeaching: 0 },
          { Date: "2026-11-11T00:00:00+01:00", Unsolved: 1, Ok: 0, Missed: 0, Late: 0, Soon: 0, School: 0, DistanceTeaching: 0 },
        ],
        AbsencesPerSubject: [],
      });
    }
    if (url.pathname === "/api/3/timetable/actual") {
      const monday = url.searchParams.get("date")!;
      timetableRequests.push(monday);
      const wednesday = new Date(`${monday}T12:00:00Z`);
      wednesday.setUTCDate(wednesday.getUTCDate() + 2);
      return Response.json({
        Hours: [1, 2].map((id) => ({ Id: id, Caption: String(id), BeginTime: "08:00", EndTime: "08:45" })),
        Subjects: [
          { Id: "6", Abbrev: "M", Name: "Matematika" },
          { Id: "7", Abbrev: "ČJ", Name: "Český jazyk" },
        ],
        Days: [
          {
            DayOfWeek: 3,
            Date: `${wednesday.toISOString().slice(0, 10)}T00:00:00+01:00`,
            DayType: "WorkDay",
            Atoms: [
              { HourId: 1, SubjectId: "6", GroupIds: [], CycleIds: [], HomeworkIds: [] },
              { HourId: 2, SubjectId: "7", GroupIds: [], CycleIds: [], HomeworkIds: [] },
            ],
          },
        ],
      });
    }
    return base(input, init);
  };
}

/** Runs the consent page: QR challenge, approval in the app, then the claim. */
async function connect(
  h: Harness,
  clientId: string,
  challenge: string,
  assistant: { redirect: string; name: string; host: string; verified?: boolean } = CHATGPT,
) {
  const verified = assistant.verified ?? true;
  const authorize = await h.app.request(authorizeUrl(clientId, challenge, { redirect_uri: assistant.redirect }));
  expect(authorize.status).toBe(302);
  const location = new URL(authorize.headers.get("Location")!, ORIGIN);
  expect(location.pathname).toBe("/connect");
  const request = location.searchParams.get("request")!;

  const browser = { Origin: ORIGIN, "User-Agent": IPHONE_UA, "Content-Type": "application/json" };
  const start = await h.app.request(`${ORIGIN}/api/oauth/connect/start`, {
    method: "POST",
    headers: browser,
    body: JSON.stringify({ request, ...(assistant.name === "ChatGPT" && { user13Plus: true, student13Plus: true }) }),
  });
  expect(start.status).toBe(200);
  const cookie = /__Host-gradey_qr=([^;]+)/.exec(start.headers.get("Set-Cookie") ?? "")![1];
  const started = (await start.json()) as Record<string, any>;
  expect(started.client).toEqual({ name: assistant.name, host: assistant.host, verified });
  const qrSecret = new URL(started.qrPayload).searchParams.get("t")!;

  const mobile = { Authorization: "Bearer mobile-jwt", "Content-Type": "application/json" };
  const inspect = await h.app.request(`${ORIGIN}/api/mobile/qr/inspect`, {
    method: "POST",
    headers: mobile,
    body: JSON.stringify({ challengeId: started.challengeId, qrSecret }),
  });
  const preview = (await inspect.json()) as Record<string, any>;
  expect(preview).toMatchObject({
    connectionKind: "connector",
    browserName: assistant.name,
    osName: verified ? "AI connector" : "Unverified AI connector",
    deviceLabel: `${assistant.name} (${assistant.host})`,
    connectorHost: assistant.host,
    connectorVerified: verified,
  });
  const approve = await h.app.request(`${ORIGIN}/api/mobile/qr/approve`, {
    method: "POST",
    headers: { ...mobile, "x-gradey-provider-session": "tokens-only-v1", "x-gradey-pairing-confirm": "code-v1" },
    body: JSON.stringify({
      challengeId: started.challengeId,
      qrSecret,
      provider: "bakalari",
      base_url: "https://bakalari.gymnazium.cz/",
      student_name: "Jan Novák",
      token_payload: {
        provider: "bakalari",
        baseURL: "https://bakalari.gymnazium.cz/",
        accessToken: "bak-access",
        refreshToken: "bak-refresh",
        tokenType: "Bearer",
        expiresAt: "2026-11-25T12:00:00.000Z",
        webSessionEstablishedAt: "2026-11-25T07:00:05.000Z",
      },
    }),
  });
  expect(approve.status).toBe(200);
  const { confirmationCode, device } = await approve.json();
  const identity = { connectionKind: "connector", connectorHost: assistant.host, connectorVerified: verified };
  expect(device).toMatchObject(identity);
  const list = await h.app.request(ORIGIN + "/api/mobile/devices", { headers: mobile });
  expect((await list.json()).devices).toContainEqual(expect.objectContaining({ id: device.id, ...identity }));

  return h.app.request(`${ORIGIN}/api/oauth/connect/complete`, {
    method: "POST",
    headers: { ...browser, Cookie: `__Host-gradey_qr=${cookie}` },
    body: JSON.stringify({ request, challengeId: started.challengeId, code: confirmationCode }),
  });
}

function tokenRequest(h: Harness, params: Record<string, string>, headers: Record<string, string> = {}) {
  return h.app.request(`${ORIGIN}/api/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params).toString(),
  });
}

let rpcId = 0;
async function mcp(h: Harness, token: string | null, method: string, params: Record<string, unknown> = {}) {
  rpcId += 1;
  return h.app.request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: MCP_ACCEPT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
  });
}

async function callTool(h: Harness, token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(h, token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const body = (await res.json()) as Record<string, any>;
  expect(body.result.isError).toBeFalsy();
  return body.result.structuredContent as Record<string, any>;
}

describe("Gradey as an MCP server for AI assistants", () => {
  it.each([
    [undefined, "restricted"], ["false", "restricted"], ["1", "restricted"], ["true", "open"],
  ] as const)("checks the production rollout flag %s without exposing account IDs", async (flag, expected) => {
    const { app } = createProductionApp({
      NODE_ENV: "production",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: "test-key",
      WEB_BFF_GATEWAY_SECRET: MASTER_KEY,
      GRADEY_WEB_ALLOWED_ORIGINS: ORIGIN,
      GRADEY_CONNECTOR_USER_IDS: USER_ID,
      GRADEY_CONNECTOR_PUBLIC: flag,
    });
    const health = await app.request(ORIGIN + "/api/health");
    expect(await health.json()).toEqual({ ok: true, service: "gradey-web", connectorEnrollment: expected });
    const anonymous = await app.request(ORIGIN + "/mcp", { method: "POST" });
    expect(anonymous.status).toBe(401);
  });

  it("publishes OAuth discovery for the MCP resource", async () => {
    const h = harness();
    try {
      const resource = await (await h.app.request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
      expect(resource).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        resource_documentation: `${ORIGIN}/assistants`,
        authorization_servers: [ORIGIN],
        scopes_supported: ["school:read"],
      });
      const server = await (await h.app.request(`${ORIGIN}/.well-known/oauth-authorization-server`)).json();
      expect(server).toMatchObject({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/api/oauth/authorize`,
        token_endpoint: `${ORIGIN}/api/oauth/token`,
        registration_endpoint: `${ORIGIN}/api/oauth/register`,
        code_challenge_methods_supported: ["S256"],
      });

      const anonymous = await mcp(h, null, "tools/list");
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get("WWW-Authenticate")).toContain(
        `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
      );
    } finally {
      h.cleanup();
    }
  });

  it("keeps the CORS headers through the Node adapter that Vercel runs", async () => {
    const h = harness();
    const server = createServer(getRequestListener(h.app.fetch));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const requests: Array<[string, RequestInit]> = [
        ["/.well-known/oauth-protected-resource/mcp", {}],
        ["/.well-known/oauth-authorization-server", {}],
        ["/api/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
        ["/api/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=refresh_token" }],
        ["/api/oauth/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "token=x" }],
        ["/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }],
        ["/mcp", { method: "OPTIONS" }],
      ];
      for (const [path, init] of requests) {
        const response = await fetch(`${base}${path}`, {
          ...init,
          headers: { ...(init.headers as Record<string, string>), Origin: "https://claude.ai" },
        });
        expect(response.headers.get("Access-Control-Allow-Origin"), `${init.method ?? "GET"} ${path}`).toBe("*");
        expect(response.headers.get("Cache-Control"), path).toContain("no-store");
        await response.arrayBuffer();
      }
      const metadata = await fetch(`${base}/.well-known/oauth-authorization-server`);
      expect(metadata.headers.get("Content-Type")).toContain("application/json");
      expect((await metadata.json()).issuer).toBe(ORIGIN);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      h.cleanup();
    }
  });

  it.each([REDIRECT, "https://chat.openai.com/callback", "https://chatgpt.com./callback"])(
    "requires both age declarations before pairing with %s and binds them to the request", async redirect_uri => {
      const h = harness("all");
      try {
        const client = await register(h, { client_name: "School", redirect_uris: [redirect_uri] });
        const pending = async () => {
          const r = await h.app.request(authorizeUrl(client.client_id, pkce().challenge, { redirect_uri }));
          return new URL(r.headers.get("location")!, ORIGIN).searchParams.get("request")!;
        };
        const request = await pending();
        const post = (step: string, data: object, cookie = "") => h.app.request(ORIGIN + "/api/oauth/connect/" + step, {
          method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ request, ...data }),
        });
        for (const status of [{}, { user13Plus: true }, { student13Plus: true },
          { user13Plus: false, student13Plus: true }, { user13Plus: true, student13Plus: "true" }]) {
          const blocked = await post("start", status);
          expect(blocked.headers.has("set-cookie")).toBe(false);
          expect(await blocked.json()).toEqual({ ageConfirmationRequired: true, client: { name: "ChatGPT", host: new URL(redirect_uri).hostname.replace(/\.$/, ""), verified: true } });
        }
        const yes = { user13Plus: true, student13Plus: true };
        const start = await post("start", yes);
        const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
        const { challengeId } = await start.json();
        expect(challengeId).toBeTruthy();
        expect((await post("complete", { ...yes, challengeId }, "__Host-gradey_qr=ordinary")).status).toBe(403);
        expect((await post("complete", { request: await pending(), challengeId }, cookie)).status).toBe(403);
      } finally { h.cleanup(); }
    });

  it.each(["public", "allowlist"])("requires QR approval and ends read access on removal (%s)", async (mode) => {
    const h = harness(mode === "public" ? "all" : [USER_ID]);
    try {
      const client = await register(h);
      expect(client.client_secret).toBeUndefined();
      const { verifier, challenge } = pkce();

      const completed = await connect(h, client.client_id, challenge);
      expect(completed.status).toBe(200);
      const redirect = new URL((await completed.json()).redirectTo);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(REDIRECT);
      expect(redirect.searchParams.get("state")).toBe("state-123");
      expect(redirect.searchParams.get("iss")).toBe(ORIGIN);
      const code = redirect.searchParams.get("code")!;

      const exchange = {
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: `${ORIGIN}/mcp`,
      };
      const wrongVerifier = await tokenRequest(h, { ...exchange, code_verifier: pkce().verifier });
      expect((await wrongVerifier.json()).error).toBe("invalid_grant");

      const tokenRes = await tokenRequest(h, exchange);
      expect(tokenRes.status).toBe(200);
      const tokens = (await tokenRes.json()) as Record<string, any>;
      expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "school:read" });
      expect(tokens.access_token).not.toContain("bak-");

      const init = await mcp(h, tokens.access_token, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      expect(init.status).toBe(200);
      expect((await init.json()).result.serverInfo.name).toBe("gradey");

      const list = (await (await mcp(h, tokens.access_token, "tools/list")).json()) as Record<string, any>;
      const tools = list.result.tools as Array<Record<string, any>>;
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "get_absence",
        "get_homework",
        "get_marks",
        "get_overview",
        "get_timetable",
        "simulate_marks",
      ]);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);

      const marks = await callTool(h, tokens.access_token, "get_marks", { subject: "matematika" });
      expect(marks.subjects).toHaveLength(1);
      expect(marks.subjects[0]).toMatchObject({ subject: "Matematika", average: 1.5 });
      expect(marks.subjects[0].marks.map((m: any) => m.mark)).toEqual(["1", "3"]);

      const whatIf = await callTool(h, tokens.access_token, "simulate_marks", {
        subject: "M",
        marks: [{ mark: "5", weight: 2 }],
      });
      expect(whatIf).toMatchObject({ currentAverage: 1.5, estimatedAverage: 2.67, change: 1.17 });

      const overview = await callTool(h, tokens.access_token, "get_overview");
      expect(overview.student).toMatchObject({ name: "Jan Novák", school: "Gymnázium Praha" });
      expect(overview.overallAverage).toBe(1.75);
      expect(overview.nextSchoolDay).toMatchObject({ date: "2026-11-25", isToday: true });
      expect(overview.nextSchoolDay.lessons[0]).toMatchObject({ subject: "Matematika", room: "204" });
      expect(overview.homeworkDueSoon.map((hw: any) => hw.due)).toEqual(["2026-11-26"]);
      expect(overview.absenceWarnings[0]).toMatchObject({ subject: "Matematika", level: "high", lessonsLeftBeforeLimit: 2 });

      const absence = await callTool(h, tokens.access_token, "get_absence");
      expect(absence.subjects[0]).toMatchObject({ missedLessons: 9, lessonsLeftBeforeLimit: 2 });

      const missing = (await (
        await mcp(h, tokens.access_token, "tools/call", { name: "get_marks", arguments: { subject: "Fyzika" } })
      ).json()) as Record<string, any>;
      expect(missing.result.isError).toBe(true);
      expect(missing.result.content[0].text).toContain("Matematika");

      // An hour later the access token is gone, the refresh token still works.
      h.advanceMs(61 * 60 * 1000);
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
      const refreshed = (await (
        await tokenRequest(h, {
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: client.client_id,
        })
      ).json()) as Record<string, any>;
      expect((await mcp(h, refreshed.access_token, "tools/list")).status).toBe(200);

      // The connector is a linked device; removing it ends access at once.
      const mobile = { Authorization: "Bearer mobile-jwt" };
      const { devices } = (await (await h.app.request(`${ORIGIN}/api/mobile/devices`, { headers: mobile })).json()) as {
        devices: Array<Record<string, any>>;
      };
      const device = devices.find((entry) => entry.deviceLabel === "ChatGPT (chatgpt.com)");
      expect(device).toBeDefined();
      const removed = await h.app.request(`${ORIGIN}/api/mobile/devices/${device!.id}`, {
        method: "DELETE",
        headers: mobile,
      });
      expect(removed.status).toBe(200);

      const afterRemoval = await mcp(h, refreshed.access_token, "tools/list");
      expect(afterRemoval.status).toBe(401);
      expect(afterRemoval.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
      const refreshAfterRemoval = await tokenRequest(h, {
        grant_type: "refresh_token",
        refresh_token: refreshed.refresh_token,
        client_id: client.client_id,
      });
      expect((await refreshAfterRemoval.json()).error).toBe("invalid_grant");
    } finally {
      h.cleanup();
    }
  });

  it("ends the connection when an old refresh token is used again", async () => {
    const h = harness();
    try {
      const client = await register(h);
      const { verifier, challenge } = pkce();
      const redirect = new URL((await (await connect(h, client.client_id, challenge)).json()).redirectTo);
      const first = (await (
        await tokenRequest(h, {
          grant_type: "authorization_code",
          code: redirect.searchParams.get("code")!,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: verifier,
        })
      ).json()) as Record<string, any>;

      const refresh = (token: string) =>
        tokenRequest(h, { grant_type: "refresh_token", refresh_token: token, client_id: client.client_id });

      const secondRes = await refresh(first.refresh_token);
      expect(secondRes.status).toBe(200);
      const second = (await secondRes.json()) as Record<string, any>;
      expect(second.refresh_token).not.toBe(first.refresh_token);
      expect((await mcp(h, second.access_token, "tools/list")).status).toBe(200);

      // Token A again, after it was swapped for B: someone else has a copy.
      const replay = await refresh(first.refresh_token);
      expect(replay.status).toBe(400);
      expect((await replay.json()).error).toBe("invalid_grant");

      expect((await mcp(h, second.access_token, "tools/list")).status).toBe(401);
      expect((await (await refresh(second.refresh_token)).json()).error).toBe("invalid_grant");
      const { devices } = (await (
        await h.app.request(`${ORIGIN}/api/mobile/devices`, { headers: { Authorization: "Bearer mobile-jwt" } })
      ).json()) as { devices: Array<Record<string, any>> };
      expect(devices.find((entry) => entry.deviceLabel === "ChatGPT (chatgpt.com)")).toBeUndefined();
    } finally {
      h.cleanup();
    }
  });

  it("takes an authorization code once, on every server instance, and ends the connection on replay", async () => {
    const h = harness();
    try {
      const client = await register(h);
      const { verifier, challenge } = pkce();
      const redirect = new URL((await (await connect(h, client.client_id, challenge)).json()).redirectTo);
      const exchange = {
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code")!,
        redirect_uri: REDIRECT,
        client_id: client.client_id,
        code_verifier: verifier,
      };
      const tokens = (await (await tokenRequest(h, exchange)).json()) as Record<string, any>;
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(200);

      const replay = await tokenRequest(h, exchange);
      expect((await replay.json()).error).toBe("invalid_grant");
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
      const refreshed = await tokenRequest(h, {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      });
      expect((await refreshed.json()).error).toBe("invalid_grant");
    } finally {
      h.cleanup();
    }
  });

  it("requires re-approval of older ChatGPT connections for both access and refresh", async () => {
    const h = harness();
    try {
      const client = await register(h);
      const { challenge } = pkce();
      const redirect = new URL((await (await connect(h, client.client_id, challenge)).json()).redirectTo);
      const keys = new ConnectorKeys(CSRF_KEY);
      const now = Date.parse("2026-11-25T07:00:30.000Z");
      const code = keys.openCode(redirect.searchParams.get("code"), now)!;
      expect(code.chatgpt13Plus).toBe(true);
      const old = { sessionToken: code.sessionToken, clientId: code.clientId, resource: code.resource, scope: code.scope };
      expect((await mcp(h, keys.issueAccessToken(old, now), "tools/list")).status).toBe(401);
      const expired = await tokenRequest(h, { grant_type: "refresh_token",
        refresh_token: keys.seal("refresh", old), client_id: client.client_id });
      expect((await expired.json()).error).toBe("invalid_grant");
    } finally { h.cleanup(); }
  });

  it("lets a non-ChatGPT refresh token from before rotation be traded once", async () => {
    const h = harness();
    try {
      const assistant = { redirect: "https://claude.ai/api/mcp/auth_callback", name: "Claude", host: "claude.ai" };
      const client = await register(h, { redirect_uris: [assistant.redirect] });
      const { challenge } = pkce();
      const redirect = new URL((await (await connect(h, client.client_id, challenge, assistant)).json()).redirectTo);
      const keys = new ConnectorKeys(CSRF_KEY);
      const code = keys.openCode(redirect.searchParams.get("code"), Date.parse("2026-11-25T07:00:30.000Z"))!;
      const legacy = keys.seal("refresh", {
        sessionToken: code.sessionToken,
        clientId: code.clientId,
        resource: code.resource,
        scope: code.scope,
        n: "legacy",
      });
      const refresh = (token: string) =>
        tokenRequest(h, { grant_type: "refresh_token", refresh_token: token, client_id: client.client_id });

      const upgraded = await refresh(legacy);
      expect(upgraded.status).toBe(200);
      const tokens = (await upgraded.json()) as Record<string, any>;

      expect((await (await refresh(legacy)).json()).error).toBe("invalid_grant");
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
    } finally {
      h.cleanup();
    }
  });

  it("names Claude by its return address and finishes Claude's sign-in", async () => {
    const h = harness();
    try {
      const claudeRedirect = "https://claude.ai/api/mcp/auth_callback";
      const client = await register(h, {
        client_name: "claudeai",
        redirect_uris: [claudeRedirect, "https://claude.com/api/mcp/auth_callback"],
        token_endpoint_auth_method: "client_secret_post",
      });
      const { verifier, challenge } = pkce();

      const completed = await connect(h, client.client_id, challenge, {
        redirect: claudeRedirect,
        name: "Claude",
        host: "claude.ai",
      });
      expect(completed.status).toBe(200);
      const redirect = new URL((await completed.json()).redirectTo);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(claudeRedirect);

      const tokenRes = await tokenRequest(h, {
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code")!,
        redirect_uri: claudeRedirect,
        code_verifier: verifier,
        client_id: client.client_id,
        client_secret: client.client_secret,
        resource: `${ORIGIN}/mcp`,
      });
      expect(tokenRes.status).toBe(200);
      const tokens = (await tokenRes.json()) as Record<string, any>;
      expect(tokens.refresh_token).toMatch(/^gyr_/);

      const refreshed = await tokenRequest(h, {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
        client_secret: client.client_secret,
      });
      expect(refreshed.status).toBe(200);
      const list = await mcp(h, ((await refreshed.json()) as Record<string, any>).access_token, "tools/list");
      expect(list.status).toBe(200);
      expect(((await list.json()) as Record<string, any>).result.tools.length).toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  });

  it("never lets an unknown return address borrow a known assistant's name", async () => {
    const h = harness();
    try {
      const impostorRedirect = "https://example.org/cb";
      for (const clientName of ["Claude", "ChatGPT", "C l a u d e", "Cl4ude Desktop", "Ｃｈａｔ GPT", "Gradey AI"]) {
        const client = await register(h, { client_name: clientName, redirect_uris: [impostorRedirect] });
        const { challenge } = pkce();
        const completed = await connect(h, client.client_id, challenge, {
          redirect: impostorRedirect,
          name: "AI assistant",
          host: "example.org",
          verified: false,
        });
        expect(completed.status).toBe(200);
      }

      const lookalike = "https://claude.ai.example.org/cb";
      const client = await register(h, { client_name: "Notes Helper", redirect_uris: [lookalike] });
      const { challenge } = pkce();
      const completed = await connect(h, client.client_id, challenge, {
        redirect: lookalike,
        name: "Notes Helper",
        host: "claude.ai.example.org",
        verified: false,
      });
      expect(completed.status).toBe(200);
    } finally {
      h.cleanup();
    }
  });

  it("estimates absence per subject from the timetable when the school hides it", async () => {
    const timetableRequests: string[] = [];
    const h = harness([USER_ID], schoolHidingSubjectAbsence(timetableRequests));
    try {
      const client = await register(h);
      const { verifier, challenge } = pkce();
      const completed = await connect(h, client.client_id, challenge);
      const code = new URL((await completed.json()).redirectTo).searchParams.get("code")!;
      const tokens = (await (
        await tokenRequest(h, {
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT,
          client_id: client.client_id,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`,
        })
      ).json()) as Record<string, any>;

      const absence = await callTool(h, tokens.access_token, "get_absence");
      // 1 September to today (25 November): 13 Wednesdays.
      expect(new Set(timetableRequests).size).toBe(13);
      expect(absence.subjectsSource).toBe("timetable");
      expect(absence.subjectsNote).toContain("estimated");
      expect(absence.subjects).toEqual([
        expect.objectContaining({ subject: "Český jazyk", missedLessons: 1, totalLessons: 13 }),
        expect.objectContaining({ subject: "Matematika", missedLessons: 1, totalLessons: 13 }),
      ]);
      expect(absence.unassignedDays).toEqual([
        { date: "2026-11-11", missedLessons: 1, lessonsThatDay: ["1. Matematika", "2. Český jazyk"] },
      ]);

      // Settled weeks come from memory the next time.
      const before = timetableRequests.length;
      const overview = await callTool(h, tokens.access_token, "get_overview");
      expect(overview.absenceWarningsNote).toContain("Estimated");
      expect(timetableRequests.length - before).toBeLessThanOrEqual(3);
    } finally {
      h.cleanup();
    }
  });

  it("allows only the specific TestFlight-approved connection outside the account list", async () => {
    const h = harness([]);
    const authenticate = h.store.authenticateWebSession.bind(h.store);
    let betaSession = "";
    h.store.authenticateWebSession = async (input) => {
      const auth = await authenticate(input);
      if (auth) {
        betaSession ||= auth.record.id;
        auth.record.connectorTestFlight = auth.record.id === betaSession;
      }
      return auth;
    };
    try {
      const client = await register(h);
      const { verifier, challenge } = pkce();
      const completed = await connect(h, client.client_id, challenge);
      const code = new URL((await completed.json()).redirectTo).searchParams.get("code")!;
      const issued = await tokenRequest(h, {
        grant_type: "authorization_code", code, redirect_uri: REDIRECT,
        client_id: client.client_id, code_verifier: verifier, resource: ORIGIN + "/mcp",
      });
      expect(issued.status).toBe(200);
      const tokens = (await issued.json()) as { access_token: string; refresh_token: string };
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(200);
      const refresh = await tokenRequest(h, {
        grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id,
      });
      expect(refresh.status).toBe(200);
      expect((await connect(h, client.client_id, pkce().challenge)).status).toBe(403);
      betaSession = "disabled";
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(403);
    } finally {
      h.cleanup();
    }
  });

  it("revokes the new session when the account may not use connectors yet", async () => {
    const h = harness([]);
    try {
      const client = await register(h);
      const completed = await connect(h, client.client_id, pkce().challenge);
      expect(completed.status).toBe(403);
      expect((await completed.json()).code).toBe("connector_not_available");
      const { devices } = (await (
        await h.app.request(`${ORIGIN}/api/mobile/devices`, { headers: { Authorization: "Bearer mobile-jwt" } })
      ).json()) as { devices: Array<Record<string, any>> };
      expect(devices.some((entry) => entry.deviceLabel === "ChatGPT (chatgpt.com)")).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  it("never redirects to a self-registered client's address before the user approves", async () => {
    const h = harness();
    try {
      const client = await register(h, { redirect_uris: ["https://phish.example/login"] });
      const { challenge } = pkce();
      for (const extra of <Record<string, string>[]>[
        { response_type: "token" },
        { code_challenge_method: "plain" },
        { code_challenge: "short" },
        { state: "x".repeat(1025) },
        { resource: "https://other.example/mcp" },
      ]) {
        const response = await h.app.request(
          authorizeUrl(client.client_id, challenge, { redirect_uri: "https://phish.example/login", ...extra }),
        );
        expect(response.status).toBe(400);
        expect(response.headers.get("Location")).toBeNull();
        expect(response.headers.get("Content-Type")).toContain("text/html");
        expect(await response.text()).toContain("Gradey can't connect this app");
      }
    } finally {
      h.cleanup();
    }
  });

  it("checks the client, its redirect address, PKCE and its secret", async () => {
    const h = harness();
    try {
      const client = await register(h);
      const { challenge } = pkce();

      const forged = await h.app.request(authorizeUrl(`${client.client_id}x`, challenge));
      expect(forged.status).toBe(400);

      const elsewhere = await h.app.request(authorizeUrl(client.client_id, challenge, { redirect_uri: "https://evil.example/cb" }));
      expect(elsewhere.status).toBe(400);
      expect(elsewhere.headers.get("Location")).toBeNull();

      const noPkce = await h.app.request(authorizeUrl(client.client_id, challenge, { code_challenge_method: "plain" }));
      expect(noPkce.status).toBe(400);
      expect(noPkce.headers.get("Location")).toBeNull();
      expect(await noPkce.text()).toContain("PKCE with S256 is required");

      const otherResource = await h.app.request(
        authorizeUrl(client.client_id, challenge, { resource: "https://other.example/mcp" }),
      );
      expect(otherResource.status).toBe(400);
      expect(otherResource.headers.get("Location")).toBeNull();

      const badRedirect = await h.app.request(`${ORIGIN}/api/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
      });
      expect(badRedirect.status).toBe(400);
      expect((await badRedirect.json()).error).toBe("invalid_redirect_uri");

      // RFC 7591: no method means client_secret_basic, which needs the secret.
      const confidential = await register(h, { token_endpoint_auth_method: undefined });
      expect(confidential.token_endpoint_auth_method).toBe("client_secret_basic");
      const withoutSecret = await tokenRequest(h, {
        grant_type: "refresh_token",
        refresh_token: "gyr_nothing",
        client_id: confidential.client_id,
      });
      expect(withoutSecret.status).toBe(401);
      expect((await withoutSecret.json()).error).toBe("invalid_client");
      const basic = Buffer.from(
        `${encodeURIComponent(confidential.client_id)}:${encodeURIComponent(confidential.client_secret)}`,
      ).toString("base64");
      const withSecret = await tokenRequest(
        h,
        { grant_type: "refresh_token", refresh_token: "gyr_nothing" },
        { Authorization: `Basic ${basic}` },
      );
      expect((await withSecret.json()).error).toBe("invalid_grant");

      const garbage = await mcp(h, "gya_not-a-token", "tools/list");
      expect(garbage.status).toBe(401);
    } finally {
      h.cleanup();
    }
  });
});

describe("connector refresh tokens", () => {
  const keys = new ConnectorKeys(CSRF_KEY);
  const grant = { sessionToken: "session", clientId: "client", resource: `${ORIGIN}/mcp`, scope: "school:read" };
  const jti = "AAAAAAAAAAAAAAAAAAAAAA";

  it("carry a jti and expire", () => {
    const issuedAt = Date.parse("2026-11-25T07:00:00.000Z");
    const token = keys.issueRefreshToken(grant, jti, issuedAt);
    expect(keys.openRefreshToken(token, issuedAt + REFRESH_TOKEN_TTL_MS - 1)).toMatchObject({ ...grant, jti });
    expect(keys.openRefreshToken(token, issuedAt + REFRESH_TOKEN_TTL_MS)).toBeNull();
  });

  it("reject a jti without an expiry", () => {
    const token = keys.seal("refresh", { ...grant, jti });
    expect(keys.openRefreshToken(token, Date.now())).toBeNull();
  });
});

describe("Private ChatGPT sample account", () => {
  const page = ORIGIN + "/api/oauth/reviewer";
  const password = randomBytes(32).toString("base64url");
  function demo(walkthrough?: string) {
    const ledger = new Map<string, string>();
    const h = harness("all", async () => { throw new Error("Review must never call a school"); }, {
      passwordHash: createHash("sha256").update(password).digest("hex"),
      walkthrough,
      ledger: async (req) => {
        const previous = ledger.get(req.id);
        if (req.action === "active") return !!previous;
        const valid = (previous ?? null) === req.previous;
        ledger.set(req.id, valid ? req.next : "");
        return valid;
      },
    });
    h.store.authenticateWebSession = async () => { throw new Error("Unexpected access to the student store"); };
    return h;
  }
  const form = (h: Harness, path: string, values: Record<string, string>, cookie = "", origin = ORIGIN) =>
    h.app.request(page + path, { method: "POST", headers: { Origin: origin, Cookie: cookie },
      body: new URLSearchParams(values) });
  async function signIn(h: Harness) {
    const r = await form(h, "", { username: "reviewer", password });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/HttpOnly.*SameSite=Lax.*Secure/);
    return r.headers.get("set-cookie")!.split(";")[0]!;
  }
  async function consent(h: Harness) {
    const { client_id } = await register(h);
    const { verifier, challenge } = pkce();
    const cookie = await signIn(h);
    const url = authorizeUrl(client_id, challenge);
    const response = await h.app.request(url, { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("Allow sample data");
    expect(text).not.toContain(password);
    const ticket = text.match(/name="ticket" value="([^"]+)"/)![1]!;
    return { client_id, verifier, cookie, ticket, url };
  }
  it("keeps the origin on reviewer forms while rejecting opaque and foreign origins", async () => {
    const h = demo();
    try {
      expect((await h.app.request(page)).headers.get("referrer-policy")).toBe("strict-origin");
      const { cookie, url, ticket } = await consent(h);
      const approved = await h.app.request(url, { headers: { Cookie: cookie } });
      expect(approved.headers.get("referrer-policy")).toBe("strict-origin");
      expect((await h.app.request(url)).headers.get("referrer-policy")).toBe("no-referrer");
      for (const origin of ["null", "https://elsewhere.test"]) {
        expect((await form(h, "", { username: "reviewer", password }, "", origin)).status).toBe(403);
        expect((await form(h, "/approve", { ticket, choice: "allow" }, cookie, origin)).status).toBe(403);
      }
      const grant = await form(h, "/approve", { ticket, choice: "allow" }, cookie);
      expect(grant.status).toBe(303);
      expect(grant.headers.get("referrer-policy")).toBe("no-referrer");
    } finally { h.cleanup(); }
  });
  it.each(["allow", "cancel"])("finishes browser consent locally before returning to ChatGPT (%s)", async choice => {
    const h = demo();
    try {
      const { cookie, ticket, url, client_id, verifier } = await consent(h);
      const screen = await h.app.request(url, { headers: { Cookie: cookie } });
      expect(screen.headers.get("content-security-policy")).toContain("form-action 'self';");
      const response = await h.app.request(page + "/approve", {
        method: "POST", headers: { Origin: ORIGIN, Cookie: cookie, Accept: "text/html,application/xhtml+xml" },
        body: new URLSearchParams({ ticket, choice }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      const body = await response.text();
      const target = body.match(/http-equiv="refresh" content="0;url=([^"]+)"/)![1]!;
      expect(body).toContain(`href="${target}"`);
      expect(body).not.toContain(ticket);
      const callback = new URL(target.replaceAll("&amp;", "&"));
      expect(callback.origin + callback.pathname).toBe(REDIRECT);
      expect(callback.searchParams.get("state")).toBe("state-123");
      expect(callback.searchParams.get("iss")).toBe(ORIGIN);
      if (choice === "cancel") {
        expect(callback.searchParams.get("error")).toBe("access_denied");
        expect(callback.searchParams.has("code")).toBe(false);
      } else {
        expect((await tokenRequest(h, { grant_type: "authorization_code", client_id, redirect_uri: REDIRECT,
          resource: ORIGIN + "/mcp", code: callback.searchParams.get("code")!, code_verifier: verifier })).status).toBe(200);
      }
    } finally { h.cleanup(); }
  });
  it("serves the private walkthrough and byte ranges only with a valid reviewer login", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gradey-video-"));
    const clip = join(dir, "test.mp4");
    writeFileSync(clip, "test-video");
    const h = demo(clip);
    const url = page + "/walkthrough";
    try {
      const loginPage = await h.app.request(url);
      expect(loginPage.headers.get("referrer-policy")).toBe("strict-origin");
      expect(await loginPage.text()).toContain("Sign in to watch");
      expect((await h.app.request(url + ".mp4")).status).toBe(401);
      const signedIn = await form(h, "", { username: "reviewer", password, watch: "1" });
      expect(signedIn.status).toBe(303);
      expect(signedIn.headers.get("location")).toBe("/api/oauth/reviewer/walkthrough");
      const headers = { cookie: signedIn.headers.get("set-cookie")!.split(";")[0]! };
      expect(await (await h.app.request(url, { headers })).text()).toContain("<video ");
      const part = await h.app.request(url + ".mp4", { headers: { ...headers, range: "bytes=0-3" } });
      expect(part.status).toBe(206);
      expect(part.headers.get("content-type")).toContain("video/mp4");
      expect(part.headers.get("cache-control")).toContain("no-store");
      expect(await part.text()).toBe("test");
      h.advanceMs(901_000);
      expect((await h.app.request(url + ".mp4", { headers })).status).toBe(401);
    } finally { h.cleanup(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("is off without a secret and requires a separate private login and explicit approval", async () => {
    const normal = harness();
    const h = demo();
    try {
      expect((await normal.app.request(page)).status).toBe(404);
      expect((await h.app.request(page + "/walkthrough")).status).toBe(404);
      expect((await form(h, "", { username: "reviewer", password: "wrong" })).status).toBe(401);
      expect((await form(h, "", { username: "reviewer", password }, "", "https://elsewhere.test")).status).toBe(403);
      const { cookie, ticket, url } = await consent(h);
      const ordinary = await h.app.request(url);
      expect(ordinary.headers.get("location")).toMatch(/^\/connect\?/);
      const other = "https://claude.ai/api/mcp/auth_callback";
      const otherClient = await register(h, { redirect_uris: [other], client_name: "Claude" });
      const unrelated = await h.app.request(authorizeUrl(otherClient.client_id, pkce().challenge, { redirect_uri: other }),
        { headers: { Cookie: cookie } });
      expect(unrelated.headers.get("location")).toMatch(/^\/connect\?/);
      const approve = { ticket, choice: "allow" };
      expect((await form(h, "/approve", approve)).status).toBe(401);
      expect((await form(h, "/approve", approve, await signIn(h))).status).toBe(400);
      const cancelled = await form(h, "/approve", { ticket, choice: "cancel" }, cookie);
      expect(cancelled.headers.get("location")).toContain("error=access_denied");
      expect(cancelled.headers.get("set-cookie")).toContain("Max-Age=0");
      h.advanceMs(901_000);
      expect((await form(h, "/approve", approve, cookie)).status).toBe(401);
    } finally { h.cleanup(); normal.cleanup(); }
  });

  it("serves all six production tools on fictional records with separate keys and rotating refresh", async () => {
    const h = demo();
    const normal = harness();
    try {
      const { cookie, ticket, verifier, client_id } = await consent(h);
      const r = await form(h, "/approve", { ticket, choice: "allow" }, cookie);
      expect(r.status).toBe(303);
      const callback = new URL(r.headers.get("location")!);
      expect(callback.searchParams.get("state")).toBe("state-123");
      const exchange = { grant_type: "authorization_code", client_id, redirect_uri: REDIRECT,
        resource: ORIGIN + "/mcp", code: callback.searchParams.get("code")!, code_verifier: verifier };
      expect((await tokenRequest(normal, exchange)).status).toBe(400);
      expect((await tokenRequest(h, { ...exchange, code_verifier: pkce().verifier })).status).toBe(400);
      const tokens = await (await tokenRequest(h, exchange)).json() as Record<string, string>;
      const token = tokens.access_token!;
      expect(tokens.scope).toBe("school:read");
      expect((await mcp(normal, token, "tools/list")).status).toBe(401);
      const overview = await callTool(h, token, "get_overview");
      expect(overview.student.school).toBe("Gradey Demo School");
      expect(overview.homeworkDueSoon).toHaveLength(2);
      const marks = await callTool(h, token, "get_marks", { subject: "Matematika" });
      expect(marks.subjects[0].average).toBe(1.5);
      const whatIf = await callTool(h, token, "simulate_marks", { subject: "M", marks: [{ mark: "1", weight: 5 }] });
      expect(whatIf.estimatedAverage).toBe(1.22);
      const week = await callTool(h, token, "get_timetable");
      expect(week.days[1].lessons[1].change.kind).toBe("roomChanged");
      expect(week.days[3].lessons[1].change.kind).toBe("canceled");
      const absence = await callTool(h, token, "get_absence");
      expect(absence.subjects[0].missedPercent).toBe(22.5);
      const hw = await callTool(h, token, "get_homework");
      expect(hw.homework.map((entry: any) => entry.due)).toEqual(["2026-11-26", "2026-11-28"]);
      for (const result of [overview, marks, whatIf, week, absence, hw]) expect(result.sampleData).toBe(true);
      const refresh = { grant_type: "refresh_token", client_id, refresh_token: tokens.refresh_token! };
      expect((await tokenRequest(h, refresh)).status).toBe(200);
      expect((await tokenRequest(h, refresh)).status).toBe(400);
      expect((await mcp(h, token, "tools/list")).status).toBe(401);
      expect((await tokenRequest(h, exchange)).status).toBe(400);
    } finally { h.cleanup(); normal.cleanup(); }
  });
});

// Fictional project and school. The six addresses follow Google's guide:
// https://developers.google.com/connected-apps/mcp/oauth
describe("Gemini Apps", () => {
  const PROJECT = "sample-project-web-gradey-app";
  const HOST = "oauth-redirect.googleusercontent.com";
  const google = (id = PROJECT) =>
    [HOST, "oauth-redirect-sandbox.googleusercontent.com", "oauth-redirect-test.googleusercontent.com"]
      .flatMap((host) => [`https://${host}/r/${id}`, `https://${host}/a/${id}`]);
  const GEMINI = { redirect: google()[0]!, name: "Gemini", host: HOST };
  const CLAUDE = { redirect: "https://claude.ai/api/mcp/auth_callback", name: "Claude", host: "claude.ai" };
  const DAY = 24 * 60 * 60 * 1000;
  const on = () => harness("all", fakeBakalari(), undefined, [PROJECT]);

  const tryRegister = (h: Harness, metadata: Record<string, unknown>) =>
    h.app.request(`${ORIGIN}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    });
  const revoke = (h: Harness, params: Record<string, string>) =>
    h.app.request(`${ORIGIN}/api/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
  const devices = async (h: Harness) => ((await (
    await h.app.request(`${ORIGIN}/api/mobile/devices`, { headers: { Authorization: "Bearer mobile-jwt" } })
  ).json()) as { devices: Array<Record<string, any>> }).devices;

  /** Registers, pairs through the QR code and trades the code for tokens. */
  async function link(h: Harness, assistant: typeof CHATGPT, metadata: Record<string, unknown>) {
    const client = await register(h, metadata);
    const { verifier, challenge } = pkce();
    const completed = await connect(h, client.client_id, challenge, assistant);
    expect(completed.status).toBe(200);
    const redirect = new URL((await completed.json()).redirectTo);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(assistant.redirect);
    const credentials: Record<string, string> = {
      client_id: client.client_id,
      ...(client.client_secret ? { client_secret: client.client_secret } : {}),
    };
    const exchange = {
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code")!,
      redirect_uri: assistant.redirect,
      code_verifier: verifier,
    };
    const response = await tokenRequest(h, { ...exchange, ...credentials });
    expect(response.status).toBe(200);
    const tokens = (await response.json()) as Record<string, any>;
    const refresh = (token: string = tokens.refresh_token) =>
      tokenRequest(h, { grant_type: "refresh_token", refresh_token: token, ...credentials });
    return { client, credentials, exchange, tokens, refresh };
  }
  const linkGemini = (h: Harness) =>
    link(h, GEMINI, { client_name: "Google", redirect_uris: google(), token_endpoint_auth_method: "client_secret_post" });

  it("is off until an operator lists an exact address", async () => {
    const h = harness("all");
    try {
      for (const redirect_uris of [google(), google().slice(0, 1), google().slice(2, 3), [REDIRECT, google()[0]]]) {
        const refused = await tryRegister(h, { client_name: "Gemini", redirect_uris });
        expect(refused.status).toBe(400);
        expect((await refused.json()).error).toBe("invalid_redirect_uri");
      }
      // A client registered while Gemini was on, or by an older server.
      const { client } = new ConnectorKeys(CSRF_KEY).registerClient({
        name: "Gemini", redirectUris: google(), authMethod: "client_secret_post", nowMs: Date.now(),
      })!;
      const authorize = await h.app.request(
        authorizeUrl(client.clientId, pkce().challenge, { redirect_uri: GEMINI.redirect }),
      );
      expect(authorize.status).toBe(400);
      expect(authorize.headers.get("Location")).toBeNull();
    } finally {
      h.cleanup();
    }
  });

  it("reads only complete production addresses from the setting", () => {
    expect(parseGeminiRedirectUris(` ${google()[0]} , ${google()[1]},https://${HOST}/r/second-project`))
      .toEqual([PROJECT, "second-project"]);
    for (const value of [
      undefined, "", "*", PROJECT, HOST, `https://${HOST}`, `https://${HOST}/r/`, `https://${HOST}/r/*`,
      `https://${HOST}/*`, "https://*.googleusercontent.com/r/abc", `http://${HOST}/r/${PROJECT}`,
      `https://${HOST}/r/${PROJECT}/more`, `https://${HOST}/r/${PROJECT}?x=1`, `https://${HOST}/r/.*`,
      `https://${HOST}.example.org/r/${PROJECT}`, google()[2],
    ]) {
      expect(parseGeminiRedirectUris(value), String(value)).toEqual([]);
    }
  });

  it("accepts Google's six addresses of the listed project and nothing around them", async () => {
    const h = on();
    try {
      const registered = await register(h, {
        client_name: "Google", redirect_uris: google(), token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      });
      expect(registered).toMatchObject({
        redirect_uris: google(), token_endpoint_auth_method: "client_secret_post",
        client_secret_expires_at: 0, scope: "school:read",
      });
      expect(registered.client_secret).toMatch(/^[\w-]{43}$/);
      // "Copy redirect URI" and a manual registration give a single address.
      await register(h, { redirect_uris: [google()[0]] });

      const [address] = google();
      for (const redirect_uris of [
        google("another-project-web-gradey-app"),
        [...google(), google("another-project")[0]],
        [...google(), "https://example.org/cb"],
        [`${address}/`], [`${address}?next=x`], [`${address}-2`], [`https://${HOST}/r/*`], [`https://${HOST}/`],
        [`https://${HOST}./r/${PROJECT}`], [`https://${HOST}:8443/r/${PROJECT}`], [`https://${HOST}/x/${PROJECT}`],
      ]) {
        const refused = await tryRegister(h, { redirect_uris });
        expect(refused.status, String(redirect_uris)).toBe(400);
        expect((await refused.json()).error).toBe("invalid_redirect_uri");
      }

      // The test environments may be registered, but never receive a code.
      for (const redirect_uri of google().slice(2)) {
        const response = await h.app.request(authorizeUrl(registered.client_id, pkce().challenge, { redirect_uri }));
        expect(response.status).toBe(400);
        expect(response.headers.get("Location")).toBeNull();
      }
    } finally {
      h.cleanup();
    }
  });

  it("pairs through the phone, reads only and keeps one refresh token", async () => {
    const h = on();
    try {
      const { client, credentials, tokens, refresh } = await linkGemini(h);
      expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "school:read" });
      expect((await devices(h)).map((entry) => entry.deviceLabel)).toContain(`Gemini (${HOST})`);
      for (const value of [client.client_id, tokens.access_token, tokens.refresh_token]) {
        expect(value.length).toBeLessThan(2048);
      }

      const initialize = await mcp(h, tokens.access_token, "initialize", {
        protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sample-client", version: "1" },
      });
      expect((await initialize.json()).result.instructions).toContain("only reads");
      const { tools } = ((await (await mcp(h, tokens.access_token, "tools/list")).json()) as any).result;
      expect(tools.map((tool: any) => tool.name).sort()).toEqual([
        "get_absence", "get_homework", "get_marks", "get_overview", "get_timetable", "simulate_marks",
      ]);
      for (const tool of tools) {
        expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
      expect((await callTool(h, tokens.access_token, "get_overview")).student.name).toBe("Jan Novák");

      // Google sends the same refresh token every time, also twice at once.
      for (let round = 0; round < 3; round += 1) {
        h.advanceMs(2 * 60 * 60 * 1000);
        for (const response of await Promise.all([refresh(), refresh()])) {
          expect(response.status).toBe(200);
          const next = (await response.json()) as Record<string, any>;
          expect(next.refresh_token).toBe(tokens.refresh_token);
          expect((await mcp(h, next.access_token, "tools/list")).status).toBe(200);
        }
      }
      // Without rotation the secret is what protects a leaked token.
      for (const client_secret of [undefined, "wrong"]) {
        const stolen = await tokenRequest(h, {
          grant_type: "refresh_token", refresh_token: tokens.refresh_token,
          client_id: credentials.client_id!, ...(client_secret ? { client_secret } : {}),
        });
        expect(stolen.status).toBe(401);
      }
    } finally {
      h.cleanup();
    }
  });

  it("still takes an authorization code once", async () => {
    const h = on();
    try {
      const { credentials, exchange, tokens, refresh } = await linkGemini(h);
      expect((await tokenRequest(h, { ...exchange, ...credentials })).status).toBe(400);
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
      expect((await (await refresh()).json()).error).toBe("invalid_grant");
    } finally {
      h.cleanup();
    }
  });

  it("ends after 14 idle days and after 30 days at the latest", async () => {
    const active = on();
    const idle = on();
    try {
      const used = await linkGemini(active);
      for (const _ of [1, 2]) {
        active.advanceMs(13 * DAY);
        expect((await used.refresh()).status).toBe(200);
      }
      active.advanceMs(5 * DAY);
      expect((await (await used.refresh()).json()).error).toBe("invalid_grant");

      const unused = await linkGemini(idle);
      idle.advanceMs(14 * DAY);
      expect((await (await unused.refresh()).json()).error).toBe("invalid_grant");
    } finally {
      active.cleanup();
      idle.cleanup();
    }
  });

  it("stops at once when the connection is removed in Gradey", async () => {
    const h = on();
    try {
      const { tokens, refresh } = await linkGemini(h);
      const { id } = (await devices(h)).find((entry) => entry.connectorHost === HOST)!;
      const removed = await h.app.request(`${ORIGIN}/api/mobile/devices/${id}`, {
        method: "DELETE", headers: { Authorization: "Bearer mobile-jwt" },
      });
      expect(removed.status).toBe(200);
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
      expect((await (await refresh()).json()).error).toBe("invalid_grant");
    } finally {
      h.cleanup();
    }
  });

  it.each(["refresh_token", "access_token", "expired access_token"])(
    "ends the connection when Google revokes its %s", async (kind) => {
      const h = on();
      try {
        const { credentials, tokens, refresh } = await linkGemini(h);
        const token = kind === "refresh_token" ? tokens.refresh_token : tokens.access_token;
        expect((await revoke(h, { token, client_id: credentials.client_id! })).status).toBe(401);
        expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(200);

        if (kind.startsWith("expired")) h.advanceMs(2 * DAY);
        expect((await revoke(h, { token, ...credentials })).status).toBe(200);
        expect((await (await refresh()).json()).error).toBe("invalid_grant");
        expect((await devices(h)).some((entry) => entry.connectorHost === HOST)).toBe(false);
        // Repeating it, or sending something unknown, also counts as done.
        expect((await revoke(h, { token, ...credentials })).status).toBe(200);
        expect((await revoke(h, { token: "gyr_unknown", ...credentials })).status).toBe(200);
      } finally {
        h.cleanup();
      }
    });

  it("asks Google to repeat a revocation that failed, and ignores another client's token", async () => {
    const h = on();
    try {
      const first = await linkGemini(h);
      h.advanceMs(1000);
      const other = await linkGemini(h);
      expect(other.client.client_id).not.toBe(first.client.client_id);
      expect((await revoke(h, { token: first.tokens.refresh_token, ...other.credentials })).status).toBe(200);
      expect((await mcp(h, first.tokens.access_token, "tools/list")).status).toBe(200);
      const original = h.store.revokeSessionByBrowser.bind(h.store);
      h.store.revokeSessionByBrowser = async () => { throw new Error("offline"); };
      const failed = await revoke(h, { token: other.tokens.refresh_token, ...other.credentials });
      expect(failed.status).toBe(503);
      expect(Number(failed.headers.get("Retry-After"))).toBeGreaterThan(0);
      h.store.revokeSessionByBrowser = original;
      expect((await revoke(h, { token: other.tokens.refresh_token, ...other.credentials })).status).toBe(200);
      expect((await mcp(h, other.tokens.access_token, "tools/list")).status).toBe(401);
    } finally {
      h.cleanup();
    }
  });

  it("stops existing connections once the project leaves the list, and still lets Google revoke them", async () => {
    const projects = [PROJECT];
    const h = harness("all", fakeBakalari(), undefined, projects);
    try {
      const { credentials, tokens, refresh } = await linkGemini(h);
      projects.length = 0;
      expect((await mcp(h, tokens.access_token, "tools/list")).status).toBe(401);
      expect((await refresh()).status).toBe(401);
      expect((await revoke(h, { token: tokens.refresh_token, ...credentials })).status).toBe(200);
      expect((await devices(h)).some((entry) => entry.connectorHost === HOST)).toBe(false);
    } finally {
      h.cleanup();
    }
  });

  // MARK: Everyone's custom apps

  const customApp = (id: string) => google(`user_bound_custom-mcp-${id}`);
  const open = () => harness("all", fakeBakalari(), undefined, parseGeminiRedirectUris(GEMINI_CUSTOM_APPS));

  it("reads the one pattern for custom apps and no variation of it", () => {
    expect(GEMINI_CUSTOM_APPS).toBe(`https://${HOST}/r/user_bound_custom-mcp-*`);
    expect(parseGeminiRedirectUris(`${google()[0]}, ${GEMINI_CUSTOM_APPS} `)).toEqual([PROJECT, GEMINI_CUSTOM_APPS]);
    for (const value of [
      `https://${HOST}/r/user_bound_*`, `https://${HOST}/r/user_bound_custom-mcp*`, `https://${HOST}/*/user_bound_custom-mcp-*`,
      `https://${HOST}/r/*`, "user_bound_custom-mcp-*", `${GEMINI_CUSTOM_APPS}*`, GEMINI_CUSTOM_APPS.replace("https", "http"),
      GEMINI_CUSTOM_APPS.replace(HOST, "oauth-redirect-test.googleusercontent.com"),
    ]) {
      expect(parseGeminiRedirectUris(value), value).toEqual([]);
    }
  });

  it("connects different people's custom apps once the pattern is on", async () => {
    const h = open();
    try {
      // The id alone, and the longer form with the server's host behind it.
      for (const id of ["0123456789abcdef01234567", "fedcba9876543210fedcba98", "0123456789abcdef01234567-gradey.eu"]) {
        const uris = customApp(id);
        const { tokens, refresh } = await link(h, { ...GEMINI, redirect: uris[0]! }, {
          client_name: "Google", redirect_uris: uris, token_endpoint_auth_method: "client_secret_post",
        });
        expect((await callTool(h, tokens.access_token, "get_overview")).student.name).toBe("Jan Novák");
        expect((await (await refresh()).json()).refresh_token).toBe(tokens.refresh_token);
      }
      // "Copy redirect URI" gives a single address.
      await register(h, { redirect_uris: customApp("0123456789abcdef01234567").slice(0, 1) });
    } finally {
      h.cleanup();
    }
  });

  it("keeps other Google projects and look-alikes out while the pattern is on", async () => {
    const h = open();
    try {
      const [mine] = customApp("0123456789abcdef01234567");
      for (const redirect_uris of [
        google(), google("user-bound-custom-mcp-0123456789abcdef"), google("custom-mcp-0123456789abcdef"),
        google("my_user_bound_custom-mcp-0123456789abcdef"), google("user_bound_other-0123456789abcdef"),
        google("User_bound_custom-mcp-0123456789abcdef"),
        customApp("*"), customApp(""), customApp("short"), customApp("0123456789abcdef%2F.."), customApp("a".repeat(151)),
        // One client, two people.
        [mine, customApp("fedcba9876543210fedcba98")[0]], [mine, google()[0]], [mine, "https://example.org/cb"],
        [`${mine}/`], [`${mine}/more`], [`${mine}?next=x`], [mine!.replace("/r/", "/x/")],
        [mine!.replace("https:", "http:")],
        [mine!.replace(HOST, `${HOST}:8443`)], [mine!.replace(HOST, `${HOST}.`)],
      ]) {
        h.advanceMs(10_000); // Stays under the registration limit.
        const response = await tryRegister(h, { redirect_uris });
        expect(response.status, String(redirect_uris)).toBe(400);
        expect((await response.json()).error).toBe("invalid_redirect_uri");
      }

      // The test environments may be registered, but never receive a code.
      const client = await register(h, { redirect_uris: customApp("0123456789abcdef01234567") });
      for (const redirect_uri of customApp("0123456789abcdef01234567").slice(2)) {
        const response = await h.app.request(authorizeUrl(client.client_id, pkce().challenge, { redirect_uri }));
        expect(response.status).toBe(400);
        expect(response.headers.get("Location")).toBeNull();
      }
    } finally {
      h.cleanup();
    }
  });

  // MARK: ChatGPT and Claude next to it

  it("leaves the public metadata as it was while Gemini is off", async () => {
    const metadata = async (h: Harness) => {
      try {
        return await (await h.app.request(`${ORIGIN}/.well-known/oauth-authorization-server`)).json();
      } finally {
        h.cleanup();
      }
    };
    const off = await metadata(harness());
    expect(off).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      scopes_supported: ["school:read"],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
      authorization_response_iss_parameter_supported: true,
      service_documentation: ORIGIN,
    });
    expect(await metadata(on())).toEqual({
      ...off,
      revocation_endpoint: `${ORIGIN}/api/oauth/revoke`,
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    });
  });

  it.each([
    ["ChatGPT", false], ["ChatGPT", true], ["Claude", false], ["Claude", true],
  ] as const)("keeps %s rotating its refresh token (Gemini on: %s)", async (name, enabled) => {
    const h = enabled ? on() : harness("all");
    try {
      const assistant = name === "Claude" ? CLAUDE : CHATGPT;
      const metadata = name === "Claude"
        ? { client_name: "claudeai", redirect_uris: [CLAUDE.redirect, "https://claude.com/api/mcp/auth_callback"],
            token_endpoint_auth_method: "client_secret_post" }
        : {};
      const { client, credentials, tokens, refresh } = await link(h, assistant, metadata);
      expect(client.token_endpoint_auth_method).toBe(name === "Claude" ? "client_secret_post" : "none");
      expect((await callTool(h, tokens.access_token, "get_overview")).student.name).toBe("Jan Novák");

      const second = (await (await refresh()).json()) as Record<string, any>;
      expect(second.refresh_token).not.toBe(tokens.refresh_token);
      // Tidying up an access token must not end a working connection.
      const tidy = await revoke(h, { token: tokens.access_token, ...credentials });
      expect((await tidy.json()).error).toBe("unsupported_token_type");
      expect((await mcp(h, second.access_token, "tools/list")).status).toBe(200);

      expect((await (await refresh(tokens.refresh_token)).json()).error).toBe("invalid_grant");
      expect((await mcp(h, second.access_token, "tools/list")).status).toBe(401);

      const again = await link(h, assistant, metadata);
      expect((await revoke(h, { token: again.tokens.refresh_token, ...again.credentials })).status).toBe(200);
      expect((await mcp(h, again.tokens.access_token, "tools/list")).status).toBe(401);
    } finally {
      h.cleanup();
    }
  });
});

describe("further addresses of the same server", () => {
  const EU = "https://gradey.eu";
  const HOST = "oauth-redirect.googleusercontent.com";
  const GEMINI = { redirect: `https://${HOST}/r/sample-project`, name: "Gemini", host: HOST };
  const CLAUDE = { redirect: "https://claude.ai/api/mcp/auth_callback", name: "Claude", host: "claude.ai" };
  const both = () => harness("all", fakeBakalari(), undefined, ["sample-project"], [EU]);

  /** The same app and store, with every request of the helpers sent to gradey.eu. */
  const atEU = (h: Harness): Harness => {
    const move = (text: string) => text.replaceAll(new URL(ORIGIN).host, new URL(EU).host);
    const request = (url: string, init: RequestInit = {}) => h.app.request(move(url), {
      ...init,
      headers: Object.fromEntries([...new Headers(init.headers)].map(([name, value]) => [name, move(value)])),
      body: typeof init.body === "string" ? move(init.body) : init.body,
    });
    return { ...h, app: { request } as unknown as Harness["app"] };
  };
  const names = async (h: Harness, origin: string, headers: Record<string, string> = {}) => {
    const read = async (path: string) => (await h.app.request(origin + path, { headers })).json();
    const resource = await read("/.well-known/oauth-protected-resource/mcp");
    const server = await read("/.well-known/oauth-authorization-server");
    const anonymous = await h.app.request(`${origin}/mcp`, { method: "POST", headers });
    return { resource, server, challenge: anonymous.headers.get("WWW-Authenticate") };
  };

  async function link(h: Harness, assistant: typeof CHATGPT) {
    const client = await register(h, {
      client_name: assistant.name, redirect_uris: [assistant.redirect], token_endpoint_auth_method: "client_secret_post",
    });
    const { verifier, challenge } = pkce();
    const completed = await connect(h, client.client_id, challenge, assistant);
    expect(completed.status).toBe(200);
    const redirect = new URL((await completed.json()).redirectTo);
    const credentials = { client_id: client.client_id as string, client_secret: client.client_secret as string };
    const response = await tokenRequest(h, {
      grant_type: "authorization_code", code: redirect.searchParams.get("code")!, redirect_uri: assistant.redirect,
      code_verifier: verifier, resource: `${ORIGIN}/mcp`, ...credentials,
    });
    expect(response.status).toBe(200);
    return { iss: redirect.searchParams.get("iss"), credentials, tokens: (await response.json()) as Record<string, any> };
  }

  it("names itself after the listed address it was asked at", async () => {
    const h = both();
    try {
      for (const origin of [ORIGIN, EU]) {
        const { resource, server, challenge } = await names(h, origin);
        expect(resource).toMatchObject({ resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "Gradey" });
        expect(server.issuer).toBe(origin);
        for (const endpoint of ["authorization", "token", "registration", "revocation"]) {
          expect(new URL(server[`${endpoint}_endpoint`]).origin, endpoint).toBe(origin);
        }
        expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
      }
      // Vercel passes the visitor's host on in this header.
      const proxied = { "x-forwarded-host": "gradey.eu", "x-forwarded-proto": "https" };
      expect((await names(h, "http://127.0.0.1:3000", proxied)).server.issuer).toBe(EU);
    } finally {
      h.cleanup();
    }
  });

  it("never takes its name from an unlisted host", async () => {
    const h = both();
    const single = harness("all");
    try {
      for (const host of ["evil.example", "gradey.eu.evil.example", "www.gradey.eu", "gradey.eu:8443"]) {
        expect((await names(h, `https://${host}`)).resource.resource, host).toBe(`${ORIGIN}/mcp`);
        expect((await names(h, EU, { "x-forwarded-host": host })).server.issuer, host).toBe(ORIGIN);
      }
      expect((await names(h, "http://gradey.eu")).server.issuer).toBe(ORIGIN);
      // Without the setting everything stays on the one public address.
      expect((await names(single, EU)).resource.resource).toBe(`${ORIGIN}/mcp`);
    } finally {
      h.cleanup();
      single.cleanup();
    }
  });

  it("connects Gemini at gradey.eu from discovery to reading and removal", async () => {
    const h = both();
    try {
      const eu = atEU(h);
      const { iss, credentials, tokens } = await link(eu, GEMINI);
      expect(iss).toBe(EU);
      expect((await callTool(eu, tokens.access_token, "get_overview")).student.name).toBe("Jan Novák");
      const refreshed = await tokenRequest(eu, {
        grant_type: "refresh_token", refresh_token: tokens.refresh_token, resource: `${ORIGIN}/mcp`, ...credentials,
      });
      expect(refreshed.status).toBe(200);
      expect((await refreshed.json()).refresh_token).toBe(tokens.refresh_token);

      const revoked = await eu.app.request(`${ORIGIN}/api/oauth/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.refresh_token, ...credentials }).toString(),
      });
      expect(revoked.status).toBe(200);
      expect((await mcp(eu, tokens.access_token, "tools/list")).status).toBe(401);
    } finally {
      h.cleanup();
    }
  });

  it.each([CHATGPT, CLAUDE])("keeps a $name connection from the first address working at both", async (assistant) => {
    const h = both();
    try {
      const { iss, credentials, tokens } = await link(h, assistant);
      expect(iss).toBe(ORIGIN);
      let refresh_token = tokens.refresh_token as string;
      for (const place of [h, atEU(h), h]) {
        const refreshed = await tokenRequest(place, {
          grant_type: "refresh_token", refresh_token, resource: `${ORIGIN}/mcp`, ...credentials,
        });
        expect(refreshed.status).toBe(200);
        const next = (await refreshed.json()) as Record<string, any>;
        for (const reader of [h, atEU(h)]) {
          expect((await callTool(reader, next.access_token, "get_overview")).student.name).toBe("Jan Novák");
        }
        refresh_token = next.refresh_token;
      }
      const foreign = await tokenRequest(h, {
        grant_type: "refresh_token", refresh_token, resource: "https://gradey.eu.evil.example/mcp", ...credentials,
      });
      expect((await foreign.json()).error).toBe("invalid_target");
    } finally {
      h.cleanup();
    }
  });

  it("refuses a sign-in for someone else's resource at either address", async () => {
    const h = both();
    try {
      const client = await register(h);
      for (const place of [h, atEU(h)]) {
        for (const resource of ["https://evil.example/mcp", `${EU}/other`, "https://gradey.eu.evil.example/mcp"]) {
          const response = await place.app.request(authorizeUrl(client.client_id, pkce().challenge, { resource }));
          expect(response.status, resource).toBe(400);
          expect(response.headers.get("Location")).toBeNull();
        }
      }
    } finally {
      h.cleanup();
    }
  });

  it("reads the addresses from the production setting", async () => {
    const issuerAtEU = async (value?: string) => {
      const { app } = createProductionApp({
        NODE_ENV: "production",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_ANON_KEY: "test-key",
        WEB_BFF_GATEWAY_SECRET: MASTER_KEY,
        GRADEY_WEB_ALLOWED_ORIGINS: ORIGIN,
        GRADEY_CONNECTOR_OTHER_ORIGINS: value,
      });
      return (await (await app.request(`${EU}/.well-known/oauth-authorization-server`)).json()).issuer;
    };
    expect(await issuerAtEU()).toBe(ORIGIN);
    expect(await issuerAtEU("")).toBe(ORIGIN);
    expect(await issuerAtEU(`https://example.org, ${EU}/`)).toBe(EU);
  });
});

describe("client registration", () => {
  const send = (h: Harness, metadata: Record<string, unknown>) =>
    h.app.request(`${ORIGIN}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://example.org/cb"], ...metadata }),
    });

  it("takes up to ten addresses that still fit through the whole sign-in", async () => {
    const h = harness();
    try {
      const uris = (count: number, length: number) =>
        Array.from({ length: count }, (_, i) => `https://example.org/${i}`.padEnd(length, "x"));
      const redirect_uris = uris(10, 280);
      const client = await register(h, { client_name: "Notes Helper", redirect_uris, token_endpoint_auth_method: "none" });
      const redirect = redirect_uris[9]!;
      const completed = await connect(h, client.client_id, pkce().challenge, {
        redirect, name: "Notes Helper", host: "example.org", verified: false,
      });
      expect(completed.status).toBe(200);
      expect((await send(h, { redirect_uris: uris(11, 40) })).status).toBe(400);
      expect((await (await send(h, { redirect_uris: uris(10, 500) })).json()).error).toBe("invalid_client_metadata");
    } finally {
      h.cleanup();
    }
  });

  it("registers what Gradey offers when a client asks for more", async () => {
    const h = harness();
    try {
      const wider = await send(h, {
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        response_types: ["code", "token"], scope: "school:read school:write openid", application_type: "web",
      });
      expect(wider.status).toBe(201);
      expect(await wider.json()).toMatchObject({
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "school:read",
      });
      for (const metadata of [
        { grant_types: ["client_credentials"] }, { response_types: ["token"] },
        { token_endpoint_auth_method: "private_key_jwt" },
      ]) {
        expect((await (await send(h, metadata)).json()).error).toBe("invalid_client_metadata");
      }
    } finally {
      h.cleanup();
    }
  });

  it.each(["Gemini", "Google Gemini", "G e m i n i", "Gem1ni", "G00gle Apps"])(
    "never shows %s for an unknown return address", async (client_name) => {
      const h = harness();
      try {
        const client = await register(h, { client_name, redirect_uris: ["https://example.org/cb"] });
        const completed = await connect(h, client.client_id, pkce().challenge, {
          redirect: "https://example.org/cb", name: "AI assistant", host: "example.org", verified: false,
        });
        expect(completed.status).toBe(200);
      } finally {
        h.cleanup();
      }
    });
});
