import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGradeyWebApp } from "../src/server/app.ts";
import type { OAuthStore } from "../src/server/oauthStore.ts";
import { ProviderReauthRequiredError, SchoolProviderProxy } from "../src/server/schoolClient.ts";
import { sha256Hex } from "../src/server/security.ts";
import { SqliteWebDeviceStore, type StoredWebSession } from "../src/server/store.ts";

const origin = "https://gradey.openside.tech";
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const verifier = "a".repeat(43);
const pkce = createHash("sha256").update(verifier).digest("base64url");
const fixedDate = new Date("2026-12-07T10:00:00Z");
const school = {
  kind: "ai_connector", provider: "bakalari", baseURL: "https://school.example.com/",
  studentName: "Sample Student", id: "sample-session",
} as StoredWebSession;

function harness(connector = school) {
  const clients = new Map<string, string[]>();
  const bindings = new Map<string, any>();
  const codes = new Map<string, any>();
  const tokens = new Map<string, any>();
  let revoked = false;
  const broker = vi.fn(async (action: string, arg: any) => {
    switch (action) {
      case "oauth-register": clients.set(arg.id, arg.redirectUris); return { ok: true };
      case "oauth-client": return clients.get(arg.id) ?? null;
      case "oauth-begin": {
        const id = randomUUID();
        bindings.set(id, arg);
        return { id };
      }
      case "oauth-complete": {
        const request = bindings.get(arg.id);
        if (!request || request.bindingHash !== arg.bindingHash) return null;
        bindings.delete(arg.id);
        codes.set(arg.codeHash, { ...request, demo: arg.demo });
        return { redirectUri: request.redirectUri, state: request.state };
      }
      case "oauth-exchange": {
        const refresh = arg.grant === "refresh_token";
        const credential = (refresh ? tokens : codes).get(arg.hash);
        if (revoked || !credential || credential.clientId !== arg.clientId || credential.resource !== arg.resource) return null;
        if (refresh) {
          if (credential.kind !== "refresh") return null;
          if (credential.used) { revoked = true; return null; }
          credential.used = true;
        } else {
          if (credential.redirectUri !== arg.redirectUri || credential.pkce !== arg.pkce) return null;
          codes.delete(arg.hash);
        }
        tokens.set(arg.accessHash, { ...credential, kind: "access" });
        tokens.set(arg.refreshHash, { ...credential, kind: "refresh", used: false });
        return { scope: credential.scope };
      }
      case "oauth-session": {
        const token = tokens.get(arg.hash);
        return !revoked && token?.kind === "access" && token.resource === arg.resource
          ? { ...connector, kind: token.demo ? "demo" : "ai_connector" } : null;
      }
      default: throw new Error("Unexpected mocked gateway action");
    }
  });
  const store = Object.assign(new SqliteWebDeviceStore(":memory:", "test-encryption-key-32-characters"), {
    oauth: broker as unknown as OAuthStore,
  });
  const provider = vi.fn(async () => Response.json({ Subjects: [{
    Subject: { Id: "math", Abbrev: "M", Name: "Mathematics" },
    Marks: [{ MarkText: "2", Weight: 4, MarkDate: "2026-12-01" }],
  }] }));
  vi.spyOn(store, "readSessionProviderSecret").mockResolvedValue({
    baseURL: connector.baseURL, accessToken: "fixture", expiresAt: "2027-01-01T00:00:00Z",
  });
  const app = createGradeyWebApp({
    store, schoolProxy: new SchoolProviderProxy(store, provider),
    oauth: {
      demo: { username: "fixture-user", password: "fixture-demo-credential" },
      challengeToken: "fixture-domain-verification",
      fetchMetadata: async (id) => Response.json({
        client_id: id, redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      }),
    }, verifyMobileToken: async () => null,
    csrfSecret: "test-csrf-key-longer-than-32-characters", now: () => fixedDate,
    loadMcpWidget: async () => "<html>Gradey</html>",
  });
  const req = (path: string, init?: RequestInit) => app.request(origin + path, init);
  const postForm = (path: string, fields: Record<string, string>, headers: HeadersInit = {}) => req(path, {
    method: "POST", body: new URLSearchParams(fields), headers,
  });
  const register = async () => {
    const result = await req("/oauth/register", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: "https://claude.ai", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
    });
    expect(result.status).toBe(201);
    return (await result.json()).client_id as string;
  };
  const authorize = (clientId: string, override: Record<string, string> = {}) => req("/oauth/authorize?" + new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code",
    code_challenge: pkce, code_challenge_method: "S256", state: "client-state", ...override,
  }));
  const issue = async (clientId: string, demo: boolean) => {
    const page = await authorize(clientId);
    expect(page.status).toBe(200);
    const cookie = page.headers.get("Set-Cookie")!.split(";")[0]!;
    const id = (await page.text()).match(/data-approval="([^"]+)"/)![1]!;
    const path = "/oauth/authorize/" + id + "/" + (demo ? "demo" : "complete");
    const form = demo ? { username: "fixture-user", password: "fixture-demo-credential" } : {} as Record<string, string>;
    const headers = { Origin: origin, Cookie: cookie };
    if (demo) {
      expect((await postForm(path, { ...form, password: "wrong" }, headers)).status).toBe(401);
      expect((await postForm(path, form, { ...headers, Origin: "https://foreign.example" })).status).toBe(403);
    }
    const done = await postForm(path, form, headers);
    const target = new URL(demo ? done.headers.get("Location")! : (await done.json()).redirect);
    expect(target.searchParams.get("state")).toBe("client-state");
    expect(target.searchParams.get("iss")).toBe(origin);
    return target.searchParams.get("code")!;
  };
  const token = (clientId: string, code: string, extra: Record<string, string> = {}) =>
    postForm("/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, ...extra },
      { Origin: "https://claude.ai", "Sec-Fetch-Site": "cross-site" });
  const refresh = (clientId: string, value: string) => postForm("/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: value });
  const rpc = (access: string, method: string, params: unknown = {}) => req("/mcp", {
    method: "POST", headers: {
      Authorization: "Bearer " + access, "Content-Type": "application/json",
      Accept: "application/json, text/event-stream", Origin: "https://claude.ai", "Sec-Fetch-Site": "cross-site",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { req, rpc, register, authorize, issue, token, refresh, store, provider, broker, revoke: () => { revoked = true; } };
}

describe("Gradey MCP and OAuth routes", () => {
  it("discovers the resource, verifies exact domain challenge, and still enforces the browser Origin guard", async () => {
    const h = harness();
    const unauthorized = await h.req("/mcp", { method: "POST", headers: { Cookie: "gradey_session=browser" } });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("WWW-Authenticate")).toContain(origin + "/.well-known/oauth-protected-resource/mcp");
    const metadata = await h.req("/.well-known/oauth-protected-resource/mcp");
    expect(await metadata.json()).toMatchObject({ resource: origin + "/mcp" });
    expect(await (await h.req("/.well-known/openai-apps-challenge")).text()).toBe("fixture-domain-verification");
    expect((await h.req("/api/auth/qr/challenges", { method: "POST", headers: { Origin: "https://foreign.example" } })).status).toBe(403);
    expect((await h.req("/api/auth/qr/challenges", { method: "POST", headers: { Origin: origin } })).status).toBe(200);
  });

  it("accepts a ChatGPT public CIMD, rejects changed redirects and requires S256", async () => {
    const h = harness();
    const id = await h.register();
    expect((await h.authorize(id, { code_challenge_method: "plain" })).status).toBe(400);
    expect((await h.authorize(id, { redirect_uri: redirectUri + "/" })).status).toBe(400);
    expect((await h.authorize("https://chatgpt.com/oauth/client.json", {
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    })).status).toBe(200);
    const code = await h.issue(id, true);
    expect((await h.token(id, code, { code_verifier: "b".repeat(43) })).status).toBe(400);
    expect((await h.token(id, code, { redirect_uri: redirectUri + "/" })).status).toBe(400);
    const reply = await h.token(id, code);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("Cache-Control")).toBe("no-store");
    expect((await h.token(id, code)).status).toBe(400);
    const data = await reply.json();
    expect(h.broker).toHaveBeenCalledWith("oauth-exchange", expect.objectContaining({
      hash: sha256Hex(code), accessHash: sha256Hex(data.access_token), refreshHash: sha256Hex(data.refresh_token),
    }));
    const browserSession = await h.req("/api/auth/session", { headers: { Cookie: "gradey_session=" + data.access_token } });
    expect(await browserSession.json()).toMatchObject({ authenticated: false });
  });

  it("rotates refresh and denies MCP after revocation or reuse", async () => {
    for (const reuse of [true, false]) {
      const h = harness();
      const id = await h.register();
      const first = await (await h.token(id, await h.issue(id, true))).json();
      const refreshed = await h.refresh(id, first.refresh_token);
      expect(refreshed.status).toBe(200);
      const rotated = await refreshed.json();
      expect(rotated.refresh_token).not.toBe(first.refresh_token);
      expect((await h.rpc(rotated.access_token, "tools/list")).status).toBe(200);
      if (reuse) expect((await h.refresh(id, first.refresh_token)).status).toBe(400);
      else h.revoke();
      expect((await h.rpc(rotated.access_token, "tools/list")).status).toBe(401);
    }
  });

  it("serves all eight demo tools and widget resources without touching a school", async () => {
    const h = harness();
    const id = await h.register();
    const { access_token } = await (await h.token(id, await h.issue(id, true))).json();
    const { result } = await (await h.rpc(access_token, "tools/list")).json();
    expect(result.tools).toHaveLength(8);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.title).toBeTruthy();
      let args = {};
      if (tool.name === "get_marks") args = { subject: "math" };
      if (tool.name === "simulate_grade") args = { subject: "math", mark: "1", weight: 5 };
      const call = await (await h.rpc(access_token, "tools/call", { name: tool.name, arguments: args })).json();
      expect(call.result.structuredContent).toMatchObject({ demo: true, fetchedAt: fixedDate.toISOString() });
      if (tool.name === "simulate_grade") expect(call.result.structuredContent.estimatedAverage).toBeCloseTo(1.6);
    }
    const widget = await (await h.rpc(access_token, "resources/read", { uri: "ui://gradey/grades.html" })).json();
    expect(widget.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(h.provider).not.toHaveBeenCalled();
    expect(h.store.readSessionProviderSecret).not.toHaveBeenCalled();
  });

  it("uses the proxied school result and gives a reconnect error for expired school access", async () => {
    const h = harness();
    const id = await h.register();
    const { access_token } = await (await h.token(id, await h.issue(id, false))).json();
    const call = () => h.rpc(access_token, "tools/call", { name: "show_grades", arguments: {} });
    expect((await (await call()).json()).result.structuredContent).toMatchObject({
      demo: false, subjects: [{ id: "math", name: "Mathematics", average: 2 }],
    });
    expect(h.provider).toHaveBeenCalledOnce();
    vi.mocked(h.store.readSessionProviderSecret).mockRejectedValue(new ProviderReauthRequiredError());
    const error = (await (await call()).json()).result;
    expect(error.isError).toBe(true);
    expect(error.content[0].text).toContain("Reconnect in the Gradey app");
  });

  it("uses dedicated EduPage session data for grades, timetable and absences", async () => {
    const h = harness({ ...school, provider: "eduPage" });
    vi.mocked(h.store.readSessionProviderSecret).mockResolvedValue({
      baseURL: school.baseURL,
      eduPage: { sessionID: "edu-fixture", userID: "student42", subjects: [{ id: "math", name: "Mathematics" }] },
    });
    h.provider.mockImplementationOnce(async () => Response.json({
      vsetkyZnamky: [{ udalostid: "1", data: "2", datum: "2026-12-01" }],
      vsetkyUdalosti: { edupage: { "1": { PredmetID: "math", p_vaha: "40" } } },
    })).mockImplementationOnce(async () => new Response('gpid=1&gsh=sample&'))
      .mockImplementationOnce(async () => Response.json({
        dates: { "2026-12-07": { plan: [{ uniperiod: 1, subjectid: "math", starttime: "08:00", endtime: "08:45" }] } },
      })).mockImplementationOnce(async () => Response.json({ dateStats: { "42": { "2026-12-01": { absent: 2, excused: 1 } } } }));

    const id = await h.register();
    const { access_token } = await (await h.token(id, await h.issue(id, false))).json();
    const call = async (name: string) =>
      (await (await h.rpc(access_token, "tools/call", { name, arguments: {} })).json()).result;
    expect((await call("show_grades")).structuredContent.subjects[0]).toMatchObject({ average: 2 });
    expect((await call("show_timetable")).structuredContent.days[0].lessons[0]).toMatchObject({ subject: "Mathematics" });
    expect((await call("get_absences")).structuredContent.days[0]).toMatchObject({ ok: 1, unsolved: 1 });
    expect(await call("get_homework")).toMatchObject({ isError: true });
    expect(await call("absence_risk")).toMatchObject({ isError: true });
    expect(h.provider).toHaveBeenNthCalledWith(1, new URL("znamky/?barNoSkin=1", school.baseURL),
      expect.objectContaining({ headers: { Cookie: "PHPSESSID=edu-fixture" }, redirect: "manual" }));
  });
});
