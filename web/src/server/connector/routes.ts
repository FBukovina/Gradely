import type { Context, Hono } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  clientIpHash,
  generateOpaqueToken,
  isSecureRequest,
  pairingCookieName,
  parseCookies,
  serializeHttpOnlyCookie,
  sha256Hex,
  SlidingWindowRateLimiter,
  verifySameOriginRequest,
} from "../security.ts";
import {
  PairingStoreError,
  QR_CHALLENGE_TTL_MS,
  type StoredWebSession,
  type WebDeviceStore,
} from "../store.ts";
import type { SchoolProviderProxy } from "../schoolClient.ts";
import {
  CONNECTOR_SCOPE,
  CONNECTOR_USER_AGENT_FAMILY,
  ACCESS_TOKEN_TTL_MS,
  AUTHORIZATION_REQUEST_TTL_MS,
  ConnectorKeys,
  connectorRefreshJtiHash,
  FIXED_REFRESH_TOKEN_TTL_MS,
  isClientAllowed,
  isGoogleClient,
  isValidCodeChallenge,
  MAX_REDIRECT_URIS,
  mayReceiveCode,
  mayRegisterRedirects,
  newConnectorJti,
  normalizeRedirectUris,
  parseClientAuthMethod,
  CONNECTOR_OS_NAME,
  connectorIdentity,
  isChatGPTCallback,
  connectionDetails,
  redirectUriMatches,
  sanitizeClientName,
  UNVERIFIED_CONNECTOR_OS_NAME,
  verifyPkce,
  type AuthorizationRequest,
  type ConnectorClient,
  type GrantClaims,
} from "./tokens.ts";
import { createGradeyMcpServer } from "./tools.ts";
import { mountReview, type ReviewOptions } from "./review.ts";
import { reviewContext } from "./review-data.ts";

// Gradey as a remote MCP server for ChatGPT, Claude and other AI assistants.
//
// OAuth 2.1 with PKCE, stateless client registration (RFC 7591), revocation
// (RFC 7009), protected resource metadata (RFC 9728) and authorization server
// metadata (RFC 8414).
// The consent step is the QR pairing the web app already uses: the phone
// approves a challenge labelled with the assistant's name, mints a dedicated
// Bakaláři token family for it, and the result is one more linked device
// that the user can revoke from the app or the web.

export interface ConnectorOptions {
  /** The public origin, e.g. https://gradey.openside.tech. Issuer and resource derive from it. */
  publicOrigin?: string;
  /**
   * Further addresses of this same server, e.g. https://gradey.eu. A request
   * to one of them gets that address as its issuer and resource, any other
   * host gets publicOrigin.
   */
  otherOrigins?: string[];
  /** Gradey user ids that may finish connecting, or "all". Separate from individually verified TestFlight sessions. */
  allowedUserIds?: string[] | "all";
  /** Gemini's Google project ids, see parseGeminiRedirectUris. Empty keeps Gemini off. */
  geminiProjects?: string[];
  review?: ReviewOptions;
}

interface MountOptions extends ConnectorOptions {
  store: WebDeviceStore;
  schoolProxy: SchoolProviderProxy;
  rootSecret: string;
  allowedOrigins: Set<string>;
  forceSecureCookies?: boolean;
  now: () => Date;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "600",
};

const MAX_MCP_BODY_BYTES = 256 * 1024;

export function mountConnectorRoutes(app: Hono, options: MountOptions): void {
  const keys = new ConnectorKeys(options.rootSecret);
  const review = options.review
    ? mountReview(app, options.review, options.rootSecret, options.allowedOrigins, options.now)
    : undefined;
  const store = options.store;
  const allowedUsers = options.allowedUserIds ?? [];
  const geminiProjects = options.geminiProjects ?? [];
  const registerLimiter = new SlidingWindowRateLimiter(20, 60_000);
  const startLimiter = new SlidingWindowRateLimiter(25, 60_000);
  const completeLimiter = new SlidingWindowRateLimiter(30, 60_000);
  const tokenLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const revokeLimiter = new SlidingWindowRateLimiter(60, 60_000);
  const mcpLimiter = new SlidingWindowRateLimiter(120, 60_000);

  const mainOrigin = trimSlash(options.publicOrigin || [...options.allowedOrigins][0] || "");
  const otherOrigins = (options.otherOrigins ?? []).map(trimSlash);

  const originFor = (c: Context): string => {
    const url = new URL(c.req.url);
    const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() || url.protocol.replace(":", "");
    const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? url.host;
    const requested = `${proto}://${host}`;
    // The host comes from the request, so only a listed one may name the server.
    if (otherOrigins.includes(requested)) return requested;
    return mainOrigin || requested;
  };
  const resourceFor = (c: Context) => `${originFor(c)}/mcp`;
  // The addresses lead to one server with the same data and permissions, so a
  // connection made through one keeps working through the others.
  const isOwnResource = (c: Context, resource: string) =>
    [originFor(c), mainOrigin, ...otherOrigins].some((origin) => trimSlash(resource) === `${origin}/mcp`);
  const resourceMetadataUrl = (c: Context) =>
    `${originFor(c)}/.well-known/oauth-protected-resource/mcp`;

  const isAllowedSession = (session: StoredWebSession) =>
    allowedUsers === "all" || allowedUsers.includes(session.userId) ||
    (session.userAgentFamily === CONNECTOR_USER_AGENT_FAMILY && session.connectorTestFlight === true);

  // The only way routes open a client: a Google one counts while its project
  // is on the list, so every step and every existing grant follows the switch.
  const openClient = (clientId: unknown): ConnectorClient | null => {
    const client = keys.openClient(clientId);
    return client && isClientAllowed(client, geminiProjects) ? client : null;
  };

  // Builds a new response instead of editing the given one: on Vercel the
  // Node adapter writes a c.json() response from the headers it was created
  // with, so headers set on it afterwards never reach the client.
  const withCors = (response: Response): Response => {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };

  const preflight = () => withCors(new Response(null, { status: 204 }));

  // MARK: - Discovery

  const protectedResourceMetadata = (c: Context) =>
    withCors(
      c.json({
        resource: resourceFor(c),
        authorization_servers: [originFor(c)],
        scopes_supported: [CONNECTOR_SCOPE],
        bearer_methods_supported: ["header"],
        resource_name: "Gradey",
        resource_documentation: `${originFor(c)}/assistants`,
      }),
    );

  const authorizationServerMetadata = (c: Context) => {
    const origin = originFor(c);
    return withCors(
      c.json({
        issuer: origin,
        authorization_endpoint: `${origin}/api/oauth/authorize`,
        token_endpoint: `${origin}/api/oauth/token`,
        registration_endpoint: `${origin}/api/oauth/register`,
        // Announced along with Gemini, so ChatGPT and Claude keep seeing the
        // same metadata until then. The endpoint itself always works.
        ...(geminiProjects.length > 0
          ? {
              revocation_endpoint: `${origin}/api/oauth/revoke`,
              revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
            }
          : {}),
        scopes_supported: [CONNECTOR_SCOPE],
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
        authorization_response_iss_parameter_supported: true,
        service_documentation: origin,
      }),
    );
  };

  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    app.get(path, protectedResourceMetadata);
    app.options(path, preflight);
  }
  for (const path of [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/mcp",
  ]) {
    app.get(path, authorizationServerMetadata);
    app.options(path, preflight);
  }

  // MARK: - Client registration (RFC 7591)

  app.options("/api/oauth/register", preflight);
  app.post("/api/oauth/register", async (c) => {
    const now = options.now();
    if (!registerLimiter.allow(clientIpHash(c.req.raw), now.getTime())) {
      return withCors(c.json({ error: "slow_down", error_description: "Too many registrations" }, 429));
    }
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return withCors(registrationError(c, "invalid_client_metadata", "Send client metadata as JSON"));
    }
    const redirectUris = normalizeRedirectUris(body.redirect_uris);
    if (!redirectUris) {
      return withCors(
        registrationError(
          c,
          "invalid_redirect_uri",
          `Give 1 to ${MAX_REDIRECT_URIS} redirect URIs, each https or a loopback http address, without a fragment`,
        ),
      );
    }
    if (!mayRegisterRedirects(redirectUris, geminiProjects)) {
      return withCors(registrationError(c, "invalid_redirect_uri", "Gradey doesn't accept this Google project"));
    }
    let authMethod = parseClientAuthMethod(body.token_endpoint_auth_method);
    if (!authMethod) {
      return withCors(registrationError(c, "invalid_client_metadata", "Unsupported token_endpoint_auth_method"));
    }
    // RFC 7591 3.2.1: the response says which method the client got. Google
    // sends its secret in the form body and needs one, see isGoogleClient.
    if (authMethod === "none" && isGoogleClient({ redirectUris })) authMethod = "client_secret_post";
    // A client may ask for more than Gradey offers; the response lists what it got.
    const grantTypes = body.grant_types ?? ["authorization_code"];
    if (!Array.isArray(grantTypes) || !grantTypes.includes("authorization_code")) {
      return withCors(registrationError(c, "invalid_client_metadata", "authorization_code is required"));
    }
    const responseTypes = body.response_types ?? ["code"];
    if (!Array.isArray(responseTypes) || (responseTypes.length > 0 && !responseTypes.includes("code"))) {
      return withCors(registrationError(c, "invalid_client_metadata", "The code response type is required"));
    }

    const registered = keys.registerClient({
      name: sanitizeClientName(body.client_name),
      redirectUris,
      authMethod,
      nowMs: now.getTime(),
    });
    if (!registered) {
      return withCors(registrationError(c, "invalid_client_metadata", "The redirect URIs are too long"));
    }
    const { client, clientSecret } = registered;
    return withCors(
      c.json(
        {
          client_id: client.clientId,
          client_id_issued_at: client.issuedAt,
          ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: client.authMethod,
          scope: CONNECTOR_SCOPE,
        },
        201,
      ),
    );
  });

  // MARK: - Authorization

  app.get("/api/oauth/authorize", (c) => {
    const query = c.req.query();
    const client = openClient(query.client_id);
    if (!client) {
      return authorizePage(c, 400, "This app isn't registered with Gradey. Go back and connect it again.");
    }
    let redirectUri = query.redirect_uri;
    if (!redirectUri && client.redirectUris.length === 1) redirectUri = client.redirectUris[0];
    if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) {
      return authorizePage(c, 400, "The return address doesn't match what this app registered.");
    }
    if (!mayReceiveCode(redirectUri)) {
      return authorizePage(c, 400, "Gradey doesn't connect to Google's test environment.");
    }

    // Nothing here has been approved yet and anyone can register a client
    // with any https redirect URI, so errors before consent stay on a Gradey
    // page instead of redirecting (RFC 9700, section 4.11.2).
    const fail = (description: string) => authorizePage(c, 400, description);

    if (query.response_type !== "code") {
      return fail("Only the authorization code flow is supported");
    }
    if (query.code_challenge_method !== "S256" || !isValidCodeChallenge(query.code_challenge)) {
      return fail("PKCE with S256 is required");
    }
    if (query.state && query.state.length > 1024) {
      return fail("state is too long");
    }
    const resource = resourceFor(c);
    if (query.resource && !isOwnResource(c, query.resource)) {
      return fail(`The resource is ${resource}`);
    }

    const request: AuthorizationRequest = {
      clientId: client.clientId,
      redirectUri,
      codeChallenge: query.code_challenge,
      state: query.state ?? null,
      resource,
      scope: CONNECTOR_SCOPE,
      exp: options.now().getTime() + AUTHORIZATION_REQUEST_TTL_MS,
    };
    const consent = review?.consent(c, request);
    return consent ?? c.redirect(`/connect?request=${encodeURIComponent(keys.sealAuthorizationRequest(request))}`, 302);
  });

  /** Opens the sealed request the /connect page carries, with its client. */
  const openRequest = (value: unknown): { request: AuthorizationRequest; client: ConnectorClient } | null => {
    const request = keys.openAuthorizationRequest(value, options.now().getTime());
    if (!request) return null;
    const client = openClient(request.clientId);
    return client ? { request, client } : null;
  };

  const requestExpired = (c: Context) =>
    c.json({ error: "This connection request expired. Start again from the app.", code: "request_expired" }, 400);

  app.post("/api/oauth/connect/start", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, options.allowedOrigins)) {
        return c.json({ error: "Cross-origin request rejected" }, 403);
      }
      const now = options.now();
      const ipHash = clientIpHash(c.req.raw);
      if (!startLimiter.allow(ipHash, now.getTime())) {
        return c.json({ error: "Too many QR code requests. Wait a moment." }, 429);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const opened = openRequest(body.request);
      if (!opened) return requestExpired(c);
      const { request, client } = opened;
      const { name, host, verified } = connectorIdentity(client.name, request.redirectUri);
      const chatgpt = isChatGPTCallback(request.redirectUri);
      if (chatgpt && (body.user13Plus !== true || body.student13Plus !== true)) {
        return c.json({ ageConfirmationRequired: true, client: { name, host, verified } });
      }

      const qrSecret = generateOpaqueToken(32);
      // Bind the declaration to the exact sealed request and the QR challenge.
      // A pairing created for a different client cannot be exchanged here.
      const browserSecret = chatgpt
        ? keys.seal("chatgptPair", { requestHash: sha256Hex(String(body.request)), nonce: generateOpaqueToken(32) })
        : generateOpaqueToken(32);
      const challenge = await store.createChallenge({
        qrSecretHash: sha256Hex(qrSecret),
        browserBindingHash: sha256Hex(browserSecret),
        userAgentFamily: CONNECTOR_USER_AGENT_FAMILY,
        browserName: name,
        osName: verified ? CONNECTOR_OS_NAME : UNVERIFIED_CONNECTOR_OS_NAME,
        deviceLabel: host ? `${name} (${host})` : name,
        ipHash,
        now,
      });

      const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
      c.header(
        "Set-Cookie",
        serializeHttpOnlyCookie(pairingCookieName(secure), browserSecret, {
          secure,
          maxAgeSeconds: 90,
          sameSite: "Lax",
        }),
        { append: true },
      );

      return c.json({
        client: { name, host, verified },
        challengeId: challenge.id,
        qrPayload: `gradey://pair?v=1&c=${encodeURIComponent(challenge.id)}&t=${encodeURIComponent(qrSecret)}`,
        expiresAt: challenge.expiresAt,
        ttlSeconds: Math.floor(QR_CHALLENGE_TTL_MS / 1000),
      });
    } catch (error) {
      return connectError(c, error);
    }
  });

  app.post("/api/oauth/connect/complete", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, options.allowedOrigins)) {
        return c.json({ error: "Cross-origin request rejected" }, 403);
      }
      const now = options.now();
      if (!completeLimiter.allow(clientIpHash(c.req.raw), now.getTime())) {
        return c.json({ error: "Too many attempts. Try again shortly." }, 429);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const opened = openRequest(body.request);
      if (!opened) return requestExpired(c);
      const { request } = opened;

      const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
      const cookies = parseCookies(c.req.header("cookie") ?? null);
      const browserSecret = cookies[pairingCookieName(secure)];
      const chatgpt = isChatGPTCallback(request.redirectUri);
      const proof = keys.unseal<{ requestHash: string }>("chatgptPair", browserSecret);
      if ((chatgpt || proof) && proof?.requestHash !== sha256Hex(String(body.request))) {
        return c.json({ error: "Confirm the age requirements and reconnect.", code: "request_expired" }, 403);
      }
      const claimed = await store.claimChallengeForBrowser({
        challengeId: String(body.challengeId ?? ""),
        browserSecret,
        userAgentFamily: CONNECTOR_USER_AGENT_FAMILY,
        confirmCode: typeof body.code === "string" ? body.code.slice(0, 32) : undefined,
        now,
      });
      c.header(
        "Set-Cookie",
        serializeHttpOnlyCookie(pairingCookieName(secure), "", { secure, maxAgeSeconds: 0, sameSite: "Lax" }),
        { append: true },
      );

      const auth = await store.authenticateWebSession({
        sessionToken: claimed.sessionToken,
        userAgentFamily: CONNECTOR_USER_AGENT_FAMILY,
        allowRotation: false,
        now,
      });
      if (!auth) return c.json({ error: "The approval didn't go through. Try again.", code: "claim_failed" }, 409);
      if (!isAllowedSession(auth.record)) {
        await store.revokeSessionByBrowser(auth.record, "connector_not_available", now);
        return c.json(
          {
            error: "Connecting AI assistants isn't available for this Gradey account yet.",
            code: "connector_not_available",
          },
          403,
        );
      }

      const code = keys.issueCode(
        {
          chatgpt13Plus: chatgpt ? true : undefined,
          sessionToken: claimed.sessionToken,
          clientId: request.clientId,
          resource: request.resource,
          scope: request.scope,
        },
        request.redirectUri,
        request.codeChallenge,
        now.getTime(),
      );
      return c.json({
        redirectTo: withParams(request.redirectUri, {
          code,
          state: request.state ?? undefined,
          iss: new URL(request.resource).origin,
        }),
      });
    } catch (error) {
      return connectError(c, error);
    }
  });

  app.post("/api/oauth/connect/cancel", async (c) => {
    if (!verifySameOriginRequest(c.req.raw, options.allowedOrigins)) {
      return c.json({ error: "Cross-origin request rejected" }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const opened = openRequest(body.request);
    if (!opened) return requestExpired(c);
    return c.json({
      redirectTo: withParams(opened.request.redirectUri, {
        error: "access_denied",
        error_description: "The user canceled",
        state: opened.request.state ?? undefined,
        iss: new URL(opened.request.resource).origin,
      }),
    });
  });

  // MARK: - Token endpoint

  app.options("/api/oauth/token", preflight);
  app.post("/api/oauth/token", async (c) => {
    try {
      const now = options.now();
      const nowMs = now.getTime();
      if (!tokenLimiter.allow(clientIpHash(c.req.raw), nowMs)) {
        return withCors(tokenError(c, "slow_down", "Too many token requests", 429));
      }
      const params = await readTokenParams(c);
      const basic = parseBasicAuth(c.req.header("authorization"));
      const clientId = basic?.clientId ?? params.client_id;
      const client = openClient(clientId);
      if (!client || (params.client_id && params.client_id !== client.clientId)) {
        return withCors(tokenError(c, "invalid_client", "Unknown client", 401, !!basic));
      }
      const secret = basic?.clientSecret ?? params.client_secret;
      if (client.authMethod !== "none" && !keys.verifyClientSecret(client, secret)) {
        return withCors(tokenError(c, "invalid_client", "Client authentication failed", 401, !!basic));
      }
      const keepsRefreshToken = isGoogleClient(client);

      let grant: GrantClaims;
      let presentedJti: string | null;
      let issuer = keys;
      if (params.grant_type === "authorization_code") {
        const demo = review?.keys.openCode(params.code, nowMs);
        if (demo && review) issuer = review.keys;
        const code = demo ?? keys.openCode(params.code, nowMs);
        if (!code || code.clientId !== client.clientId) {
          return withCors(tokenError(c, "invalid_grant", "The code is invalid or expired"));
        }
        const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
        if (redirectUri !== code.redirectUri) {
          return withCors(tokenError(c, "invalid_grant", "redirect_uri doesn't match"));
        }
        if (!verifyPkce(params.code_verifier, code.codeChallenge)) {
          return withCors(tokenError(c, "invalid_grant", "PKCE verification failed"));
        }
        if (params.resource && !isOwnResource(c, params.resource)) {
          return withCors(tokenError(c, "invalid_target", "Unknown resource"));
        }
        grant = { sessionToken: code.sessionToken, clientId: code.clientId, resource: code.resource, scope: code.scope,
          chatgpt13Plus: code.chatgpt13Plus };
        // Each approval makes a new session with one code, so the code is
        // used once the session holds a refresh token jti.
        presentedJti = null;
      } else if (params.grant_type === "refresh_token") {
        const demo = review?.keys.openRefreshToken(params.refresh_token, nowMs);
        if (demo && review) issuer = review.keys;
        const refresh = demo ?? keys.openRefreshToken(params.refresh_token, nowMs);
        if (!refresh || refresh.clientId !== client.clientId) {
          return withCors(tokenError(c, "invalid_grant", "The refresh token is invalid"));
        }
        if (params.resource && !isOwnResource(c, params.resource)) {
          return withCors(tokenError(c, "invalid_target", "Unknown resource"));
        }
        grant = { sessionToken: refresh.sessionToken, clientId: refresh.clientId, resource: refresh.resource, scope: refresh.scope,
          chatgpt13Plus: refresh.chatgpt13Plus };
        presentedJti = refresh.jti;
      } else {
        return withCors(tokenError(c, "unsupported_grant_type", "Use authorization_code or refresh_token"));
      }

      // A replayed code or refresh token means someone else holds it, so the
      // store ends the whole connection (RFC 9700 4.14.2). Google repeats its
      // refresh token on purpose: the store swaps that jti for itself, which
      // still fails once the token isn't the session's current one.
      const nextJti = keepsRefreshToken && presentedJti ? presentedJti : newConnectorJti();
      const previous = presentedJti === null ? null : connectorRefreshJtiHash(presentedJti);
      const next = connectorRefreshJtiHash(nextJti);
      let rotated: boolean;
      if (review && issuer === review.keys) {
        rotated = await review.ledger({ action: "rotate", id: sha256Hex(grant.sessionToken), previous, next });
      } else {
        const session = await connectorSession(grant.sessionToken, now);
        if (!session || !isAllowedSession(session)) {
          return withCors(tokenError(c, "invalid_grant", "This connection was removed in Gradey"));
        }
        if (!ageRequirementMet(session, grant)) {
          return withCors(tokenError(c, "invalid_grant", "Reconnect Gradey to confirm eligibility for ChatGPT."));
        }
        rotated = await store.rotateConnectorRefreshToken(session, {
          presentedJtiHash: previous, nextJtiHash: next, now,
        });
        if (rotated) await store.touchSessionActivity(session, now);
      }
      if (!rotated) {
        return withCors(
          tokenError(c, "invalid_grant", "This grant was already used. Connect Gradey again."),
        );
      }
      return withCors(
        c.json({
          access_token: issuer.issueAccessToken(grant, nowMs),
          token_type: "Bearer",
          expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
          refresh_token: keepsRefreshToken && presentedJti
            ? params.refresh_token
            : issuer.issueRefreshToken(grant, nextJti, nowMs, keepsRefreshToken ? FIXED_REFRESH_TOKEN_TTL_MS : undefined),
          scope: grant.scope,
        }),
      );
    } catch (error) {
      console.error("[gradey-connector] token request failed:", error instanceof Error ? error.message : error);
      return withCors(tokenError(c, "server_error", "Try again in a moment", 500));
    }
  });

  // Credentials issued before the declaration must not keep working for ChatGPT.
  // Synthetic review grants use separate keys and never access school records.
  const ageRequirementMet = (session: StoredWebSession, grant: GrantClaims): boolean => {
    if (grant.chatgpt13Plus === true) return true;
    const client = openClient(grant.clientId);
    if (!client || client.redirectUris.every(isChatGPTCallback)) return false;
    const host = connectionDetails(session).connectorHost;
    if (host) return !isChatGPTCallback("https://" + host);
    return !client.redirectUris.some(isChatGPTCallback);
  };

  const connectorSession = async (sessionToken: string, now: Date): Promise<StoredWebSession | null> => {
    const auth = await store.authenticateWebSession({
      sessionToken,
      userAgentFamily: CONNECTOR_USER_AGENT_FAMILY,
      allowRotation: false,
      now,
    });
    return auth?.record ?? null;
  };

  // MARK: - Revocation (RFC 7009)

  app.options("/api/oauth/revoke", preflight);
  app.post("/api/oauth/revoke", async (c) => {
    try {
      const now = options.now();
      if (!revokeLimiter.allow(clientIpHash(c.req.raw), now.getTime())) return withCors(revocationBusy(c));
      const params = await readTokenParams(c);
      const basic = parseBasicAuth(c.req.header("authorization"));
      // Turning Gemini off must not keep Google from ending a connection.
      const client = keys.openClient(basic?.clientId ?? params.client_id);
      const secret = basic?.clientSecret ?? params.client_secret;
      if (
        !client || (params.client_id && params.client_id !== client.clientId) ||
        !keys.verifyClientSecret(client, secret)
      ) {
        return withCors(tokenError(c, "invalid_client", "Client authentication failed", 401, !!basic));
      }
      if (!params.token) return withCors(tokenError(c, "invalid_request", "token is required"));

      // Both kinds carry their own prefix, so token_type_hint adds nothing.
      const refresh = keys.openRefreshToken(params.token, now.getTime());
      // By the time someone disconnects, the access token has usually expired.
      // It still says which connection to end, so its age doesn't matter here.
      const access = refresh ? null : keys.openAccessToken(params.token, 0);
      const grant = refresh ?? access;
      if (review?.keys.openRefreshToken(params.token, 0) || review?.keys.openAccessToken(params.token, 0)) {
        return withCors(tokenError(c, "unsupported_token_type", "Sample connections can't be revoked here"));
      }
      if (grant && grant.clientId === client.clientId) {
        // Google sends whichever token it holds and means the connection. For
        // others, an access token alone may be routine clean-up.
        if (access && !isGoogleClient(client)) {
          return withCors(tokenError(c, "unsupported_token_type", "Send the refresh token to disconnect"));
        }
        const session = await connectorSession(grant.sessionToken, now);
        if (session) await store.revokeSessionByBrowser(session, "connector_revoked", now);
      }
      // An unknown or already ended token counts as revoked (RFC 7009 2.2).
      return withCors(new Response(null, { status: 200 }));
    } catch (error) {
      console.error("[gradey-connector] revocation failed:", error instanceof Error ? error.message : error);
      return withCors(revocationBusy(c));
    }
  });

  // MARK: - MCP endpoint (Streamable HTTP, stateless, JSON responses)

  app.options("/mcp", preflight);
  app.all("/mcp", async (c) => {
    const now = options.now();
    const unauthorized = (error?: string) => {
      const parts = [`resource_metadata="${resourceMetadataUrl(c)}"`, `scope="${CONNECTOR_SCOPE}"`];
      if (error) parts.unshift(`error="${error}"`);
      return withCors(
        c.json(
          { error: error ?? "unauthorized", error_description: "Connect Gradey to use this server" },
          401,
          { "WWW-Authenticate": `Bearer ${parts.join(", ")}` },
        ),
      );
    };

    const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization")?.trim() ?? "");
    if (!match?.[1]) return unauthorized();
    const demo = review?.keys.openAccessToken(match[1], now.getTime());
    const claims = demo ?? keys.openAccessToken(match[1], now.getTime());
    if (!claims || !isOwnResource(c, claims.resource)) return unauthorized("invalid_token");

    try {
      let context;
      if (demo && review) {
        const id = sha256Hex(demo.sessionToken);
        if (!await review.ledger({ action: "active", id })) return unauthorized("invalid_token");
        context = reviewContext(options.now);
      } else {
        const session = await connectorSession(claims.sessionToken, now);
        if (!session || !ageRequirementMet(session, claims)) return unauthorized("invalid_token");
        if (!isAllowedSession(session)) {
          return withCors(c.json({ error: "Connecting AI assistants isn't available for this Gradey account" }, 403));
        }
        context = { session, proxy: options.schoolProxy, now: options.now };
      }
      if (!mcpLimiter.allow(demo ? "review:" + sha256Hex(demo.sessionToken) : context.session.id, now.getTime())) {
        return withCors(c.json({ error: "Too many requests. Wait a moment." }, 429));
      }
      if (c.req.method !== "POST") {
        return withCors(c.json({ error: "Use POST" }, 405, { Allow: "POST, OPTIONS" }));
      }

      const text = await c.req.text();
      if (Buffer.byteLength(text, "utf8") > MAX_MCP_BODY_BYTES) {
        return withCors(c.json({ jsonrpc: "2.0", error: { code: -32600, message: "Request too large" }, id: null }, 413));
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(text);
      } catch {
        return withCors(c.json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }, 400));
      }
      const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
      if (!demo && messages.some((message) => (message as { method?: unknown })?.method === "tools/call")) {
        await store.touchSessionActivity(context.session, now);
      }

      const server = createGradeyMcpServer(context);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await server.connect(transport);
        const response = await transport.handleRequest(c.req.raw, {
          parsedBody,
          authInfo: {
            token: match[1],
            clientId: claims.clientId,
            scopes: [claims.scope],
            expiresAt: Math.floor(claims.exp / 1000),
            resource: new URL(claims.resource),
          },
        });
        return withCors(new Response(response.body ? await response.arrayBuffer() : null, response));
      } finally {
        await transport.close().catch(() => undefined);
        await server.close().catch(() => undefined);
      }
    } catch (error) {
      console.error("[gradey-connector] MCP request failed:", error instanceof Error ? error.message : error);
      return withCors(c.json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }, 500));
    }
  });
}

// MARK: - Helpers

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function withParams(base: string, params: Record<string, string | undefined>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") url.searchParams.set(key, value);
  }
  return url.toString();
}

function registrationError(c: Context, error: string, description: string) {
  return c.json({ error, error_description: description }, 400);
}

function tokenError(
  c: Context,
  error: string,
  description: string,
  status: 400 | 401 | 429 | 500 = 400,
  basicChallenge = false,
) {
  return c.json(
    { error, error_description: description },
    status,
    basicChallenge ? { "WWW-Authenticate": 'Basic realm="gradey"' } : undefined,
  );
}

/** Clients repeat a revocation after a 503 (RFC 7009 2.2.1), so it isn't lost. */
function revocationBusy(c: Context) {
  return c.json({ error: "temporarily_unavailable" }, 503, { "Retry-After": "60" });
}

function connectError(c: Context, error: unknown) {
  if (error instanceof PairingStoreError) {
    return c.json({ error: error.message, code: error.code }, error.statusCode as 400);
  }
  console.error("[gradey-connector] connect failed:", error instanceof Error ? error.message : error);
  return c.json({ error: "Internal server error" }, 500);
}

async function readTokenParams(c: Context): Promise<Record<string, string | undefined>> {
  const type = c.req.header("content-type") ?? "";
  let raw: Record<string, unknown> = {};
  if (type.includes("application/json")) {
    raw = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  } else {
    raw = Object.fromEntries(new URLSearchParams(await c.req.text()));
  }
  const params: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length <= 8192) params[key] = value;
  }
  return params;
}

function parseBasicAuth(header: string | undefined): { clientId: string; clientSecret: string } | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header?.trim() ?? "");
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return null;
  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, " ")),
      clientSecret: decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, " ")),
    };
  } catch {
    return null;
  }
}

function authorizePage(c: Context, status: 400, message: string) {
  const escaped = message.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gradey</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:80px auto;padding:0 24px;line-height:1.5"><h1 style="font-size:22px">Gradey can't connect this app</h1><p>${escaped}</p></body></html>`,
    status,
    { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
  );
}

