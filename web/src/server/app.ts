import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  clientIpHash,
  containsProviderPassword,
  generateOpaqueToken,
  hasDedicatedBakalariWebSession,
  isSecureRequest,
  pairingCookieName,
  browserKeyCookieName,
  isBrowserKey,
  parseBrowserDeviceMetadata,
  parseCookies,
  providerURLsMatch,
  requireProviderHost,
  requireSafeProviderURL,
  safeCompareHex,
  serializeHttpOnlyCookie,
  sessionCookieName,
  sha256Hex,
  SlidingWindowRateLimiter,
  verifySameOriginRequest,
} from "./security.ts";
import {
  PairingStoreError,
  QR_CHALLENGE_TTL_MS,
  sessionOwner,
  toWebSessionSummary,
  WEB_SESSION_TTL_MS,
  type AuthenticatedWebSessionResult,
  type SessionOwner,
  type WebDeviceStore,
} from "./store.ts";
import {
  ProviderReauthRequiredError,
  SchoolProviderProxy,
  type FetchLike,
} from "./schoolClient.ts";
import type { TimetableKind } from "../shared/types.ts";
import { withSubjectAbsence } from "./absenceEstimate.ts";
import { createAndroidApkResolver } from "./androidDownload.ts";
import { mondayOfWeek, pragueDateString, shiftIsoDays } from "../shared/schoolMath.ts";
import { mountConnectorRoutes, type ConnectorOptions } from "./connector/routes.ts";

/** The browser key cookie lasts a year and is renewed on every sign-in. */
const BROWSER_KEY_TTL_SECONDS = 365 * 24 * 60 * 60;

export interface AuthenticatedMobileUser {
  userId: string;
  email?: string | null;
}

export type MobileAuthVerifier = (
  bearerToken: string,
) => Promise<AuthenticatedMobileUser | null>;

export interface GradeyWebAppOptions {
  store: WebDeviceStore;
  csrfSecret: string;
  verifyMobileToken: MobileAuthVerifier;
  schoolProxy?: SchoolProviderProxy;
  allowedOrigins?: string[];
  forceSecureCookies?: boolean;
  supabaseUrl?: string;
  appleWebServicesId?: string;
  /** Resolves the newest Gradey for Android APK URL (tests inject a stub). */
  resolveAndroidApkUrl?: () => Promise<string>;
  now?: () => Date;
  /** ChatGPT, Claude and other assistants connecting over MCP. */
  connector?: ConnectorOptions;
}

export function createSupabaseMobileVerifier(
  supabaseUrl: string,
  supabaseAnonOrServiceKey: string,
  fetchImpl: FetchLike = fetch,
): MobileAuthVerifier {
  const cleanBase = supabaseUrl.replace(/\/+$/, "");
  return async (bearerToken: string) => {
    if (!bearerToken || bearerToken.length > 8192) return null;
    const response = await fetchImpl(`${cleanBase}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: supabaseAnonOrServiceKey,
        Authorization: `Bearer ${bearerToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Record<string, any>;
    const id = typeof data?.id === "string" ? data.id.trim() : "";
    if (!id) return null;
    return {
      userId: id,
      email: typeof data?.email === "string" ? data.email : null,
    };
  };
}

function deriveCsrfToken(
  csrfSecret: string,
  sessionId: string,
  tokenHash: string,
): string {
  return createHmac("sha256", csrfSecret)
    .update(`gradey-web-csrf-v1:${sessionId}:${tokenHash}`, "utf8")
    .digest("hex");
}

function verifySessionCsrf(
  csrfSecret: string,
  providedCsrf: string | null | undefined,
  authResult: AuthenticatedWebSessionResult,
): boolean {
  if (!providedCsrf || typeof providedCsrf !== "string") return false;
  const expectedCurrent = deriveCsrfToken(
    csrfSecret,
    authResult.record.id,
    authResult.record.sessionTokenHash,
  );
  if (safeCompareHex(providedCsrf, expectedCurrent)) return true;

  if (authResult.record.previousSessionTokenHash) {
    const expectedPrev = deriveCsrfToken(
      csrfSecret,
      authResult.record.id,
      authResult.record.previousSessionTokenHash,
    );
    if (safeCompareHex(providedCsrf, expectedPrev)) return true;
  }
  return false;
}

export function createGradeyWebApp(options: GradeyWebAppOptions): Hono {
  if (!options.csrfSecret || options.csrfSecret.length < 32) {
    throw new Error("csrfSecret must be at least 32 characters");
  }

  const app = new Hono();
  const store = options.store;
  const schoolProxy = options.schoolProxy ?? new SchoolProviderProxy(store);
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const nowFn = options.now ?? (() => new Date());

  // Rate limiters against brute-force & DoS
  const qrCreateLimiter = new SlidingWindowRateLimiter(25, 60_000); // 25/min/IP
  const qrClaimLimiter = new SlidingWindowRateLimiter(30, 60_000); // 30/min/IP
  const mobileInspectLimiter = new SlidingWindowRateLimiter(20, 60_000); // 20/min/user+IP
  const passkeyLoginLimiter = new SlidingWindowRateLimiter(20, 60_000); // 20/min/IP

  // Security headers on every response
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    if (!c.res.headers.has("Referrer-Policy")) c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (
      c.req.path.startsWith("/api/") ||
      c.req.path === "/mcp" ||
      c.req.path.startsWith("/.well-known/")
    ) {
      c.header("Cache-Control", "no-store, no-cache, must-revalidate, private");
      c.header("Pragma", "no-cache");
    } else {
      c.header(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
  });

  // Helper: read session cookie & apply rotation Set-Cookie if rotated
  const resolveBrowserSession = async (
    c: any,
    allowRotation = false,
  ): Promise<AuthenticatedWebSessionResult | null> => {
    const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
    const cookies = parseCookies(c.req.header("cookie") ?? null);
    const cookieName = sessionCookieName(secure);
    // Only the name for this mode. Accepting the unprefixed name over HTTPS
    // would let any sibling subdomain plant a session cookie, which is exactly
    // what the __Host- prefix prevents.
    const rawToken = cookies[cookieName];
    if (!rawToken) return null;

    const device = parseBrowserDeviceMetadata(c.req.raw.headers);
    const now = nowFn();
    const result = await store.authenticateWebSession({
      sessionToken: rawToken,
      userAgentFamily: device.userAgentFamily,
      allowRotation,
      now,
    });

    if (result?.rotatedSessionToken) {
      c.header(
        "Set-Cookie",
        serializeHttpOnlyCookie(cookieName, result.rotatedSessionToken, {
          secure,
          maxAgeSeconds: Math.floor(WEB_SESSION_TTL_MS / 1000),
          sameSite: "Lax",
        }),
        { append: true },
      );
      const nextCsrf = deriveCsrfToken(
        options.csrfSecret,
        result.record.id,
        result.record.sessionTokenHash,
      );
      c.header("X-Gradey-CSRF-Token", nextCsrf);
    }
    return result;
  };

  const clearSessionCookies = (c: any) => {
    const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
    c.header(
      "Set-Cookie",
      serializeHttpOnlyCookie(sessionCookieName(secure), "", {
        secure,
        maxAgeSeconds: 0,
        sameSite: "Lax",
      }),
      { append: true },
    );
  };

  const clearPairingCookie = (c: any) => {
    const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
    c.header(
      "Set-Cookie",
      serializeHttpOnlyCookie(pairingCookieName(secure), "", {
        secure,
        maxAgeSeconds: 0,
        sameSite: "Lax",
      }),
      { append: true },
    );
  };

  /**
   * This browser's long-lived key, kept across sign-outs. A passkey wakes the
   * session saved under it. Issues one when missing and renews the cookie.
   */
  const browserKeyFor = (c: any): string => {
    const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
    const cookies = parseCookies(c.req.header("cookie") ?? null);
    const existing = cookies[browserKeyCookieName(secure)];
    const key = isBrowserKey(existing) ? existing : generateOpaqueToken(32);
    c.header(
      "Set-Cookie",
      serializeHttpOnlyCookie(browserKeyCookieName(secure), key, {
        secure,
        maxAgeSeconds: BROWSER_KEY_TTL_SECONDS,
        sameSite: "Lax",
      }),
      { append: true },
    );
    return key;
  };

  const readBrowserPairingSecret = (c: any): string | undefined => {
    const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
    const cookies = parseCookies(c.req.header("cookie") ?? null);
    return cookies[pairingCookieName(secure)];
  };

  const requireMobileAuth = async (
    c: any,
  ): Promise<AuthenticatedMobileUser & { owner: SessionOwner }> => {
    const authHeader = c.req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match?.[1]) {
      throw new PairingStoreError("Missing Gradey ID authorization", 401, "unauthorized");
    }
    const accessToken = match[1].trim();
    const verified = await options.verifyMobileToken(accessToken);
    if (!verified?.userId) {
      throw new PairingStoreError("Invalid or expired Gradey ID session", 401, "unauthorized");
    }
    // The gateway checks the token itself rather than trusting this userId.
    return { ...verified, owner: { userId: verified.userId, mobileAccessToken: accessToken } };
  };

  // MARK: - Health

  app.get("/api/health", (c) => c.json({
    ok: true,
    service: "gradey-web",
    connectorEnrollment: options.connector?.allowedUserIds === "all" ? "open" : "restricted",
  }));

  mountConnectorRoutes(app, {
    ...options.connector,
    store,
    schoolProxy,
    rootSecret: options.csrfSecret,
    allowedOrigins,
    forceSecureCookies: options.forceSecureCookies,
    now: nowFn,
  });

  // Sign-in screen link: always the newest APK from the Gradey-android GitHub releases.
  const resolveAndroidApkUrl = options.resolveAndroidApkUrl ?? createAndroidApkResolver();
  app.get("/api/android/latest", async (c) => c.redirect(await resolveAndroidApkUrl(), 302));

  app.get("/api/auth/apple/config", (c) => {
    const servicesId = options.appleWebServicesId?.trim() || null;
    const isHttps = isSecureRequest(c.req.raw, options.forceSecureCookies);
    return c.json({
      directWebSignInConfigured: Boolean(servicesId && options.supabaseUrl && isHttps),
      servicesId,
      supabaseUrl: options.supabaseUrl || null,
    });
  });

  // MARK: - Browser QR Pairing Routes

  app.post("/api/auth/qr/challenges", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
        return c.json({ error: "Cross-origin challenge creation is forbidden" }, 403);
      }

      const now = nowFn();
      const ipHash = clientIpHash(c.req.raw);
      if (!qrCreateLimiter.allow(ipHash, now.getTime())) {
        return c.json({ error: "Too many QR code requests. Wait a moment." }, 429);
      }

      const qrSecret = generateOpaqueToken(32);
      const browserSecret = generateOpaqueToken(32);
      const device = parseBrowserDeviceMetadata(c.req.raw.headers);

      const challenge = await store.createChallenge({
        qrSecretHash: sha256Hex(qrSecret),
        browserBindingHash: sha256Hex(browserSecret),
        userAgentFamily: device.userAgentFamily,
        browserName: device.browserName,
        osName: device.osName,
        deviceLabel: device.deviceLabel,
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

      // QR code contains ONLY version + random challenge UUID + 256-bit random token.
      // Never embeds credentials, Bakaláři tokens, or student information.
      const qrPayload = `gradey://pair?v=1&c=${encodeURIComponent(challenge.id)}&t=${encodeURIComponent(qrSecret)}`;

      return c.json({
        challengeId: challenge.id,
        qrPayload,
        expiresAt: challenge.expiresAt,
        ttlSeconds: Math.floor(QR_CHALLENGE_TTL_MS / 1000),
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/auth/qr/challenges/:id/status", async (c) => {
    try {
      const challengeId = c.req.param("id");
      const browserSecret = readBrowserPairingSecret(c);
      const challenge = await store.getChallengeForBrowser(
        challengeId,
        browserSecret,
        nowFn(),
      );
      return c.json({
        challengeId: challenge.id,
        status: challenge.status,
        expiresAt: challenge.expiresAt,
        requiresCode: challenge.requiresCode === true,
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/auth/qr/challenges/:id/events", async (c) => {
    try {
      const challengeId = c.req.param("id");
      const browserSecret = readBrowserPairingSecret(c);
      const initial = await store.getChallengeForBrowser(
        challengeId,
        browserSecret,
        nowFn(),
      );

      return streamSSE(c, async (stream) => {
        let closed = false;
        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });

        const remainingMs = Math.max(250, Date.parse(initial.expiresAt) - nowFn().getTime());
        const isTerminal = (st: string) =>
          st === "approved" || st === "expired" || st === "rejected" || st === "claimed";

        let lastEmittedStatus = initial.status;
        const emitStatus = (ev: {
          challengeId: string;
          status: string;
          expiresAt: string;
          requiresCode?: boolean;
        }) => {
          if (closed) return;
          lastEmittedStatus = ev.status as typeof initial.status;
          void stream
            .writeSSE({
              event: "status",
              data: JSON.stringify(ev),
            })
            .catch(() => {})
            .finally(() => {
              if (isTerminal(ev.status)) {
                cleanup();
                resolveDone();
              }
            });
        };

        // Subscribe BEFORE writing the initial frame so zero events can be missed or deadlocked.
        const unsubscribe = store.events.subscribeChallenge(challengeId, emitStatus);

        // When backed by Supabase (distributed store where mobile updates land in Edge Functions),
        // also poll the challenge status every 1.2s so the open SSE stream pushes real-time transitions.
        const remotePollTimer = store.isDistributed
          ? setInterval(async () => {
              if (closed) return;
              try {
                const latest = await store.getChallengeForBrowser(
                  challengeId,
                  browserSecret,
                  nowFn(),
                );
                if (!closed && latest.status !== lastEmittedStatus) {
                  emitStatus({
                    challengeId: latest.id,
                    status: latest.status,
                    expiresAt: latest.expiresAt,
                    requiresCode: latest.requiresCode === true,
                  });
                }
              } catch {
                // Handled by expiry timer / client reconnect
              }
            }, 1200)
          : null;

        const expiryTimer = setTimeout(() => {
          if (!closed) {
            void stream
              .writeSSE({
                event: "status",
                data: JSON.stringify({
                  challengeId: initial.id,
                  status: "expired",
                  expiresAt: initial.expiresAt,
                }),
              })
              .catch(() => {})
              .finally(() => {
                cleanup();
                resolveDone();
              });
          } else {
            cleanup();
            resolveDone();
          }
        }, remainingMs);

        const cleanup = () => {
          closed = true;
          clearTimeout(expiryTimer);
          if (remotePollTimer) clearInterval(remotePollTimer);
          unsubscribe();
        };

        stream.onAbort(() => {
          cleanup();
          resolveDone();
        });

        await stream.writeSSE({
          event: "status",
          data: JSON.stringify({
            challengeId: initial.id,
            status: initial.status,
            expiresAt: initial.expiresAt,
            requiresCode: initial.requiresCode === true,
          }),
        });

        if (isTerminal(initial.status)) {
          cleanup();
          return;
        }

        await donePromise;
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/auth/qr/challenges/:id/claim", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
        return c.json({ error: "Cross-origin claim request rejected" }, 403);
      }
      const now = nowFn();
      const ipHash = clientIpHash(c.req.raw);
      if (!qrClaimLimiter.allow(ipHash, now.getTime())) {
        return c.json({ error: "Too many attempts. Try again shortly." }, 429);
      }

      const challengeId = c.req.param("id");
      const browserSecret = readBrowserPairingSecret(c);
      const device = parseBrowserDeviceMetadata(c.req.raw.headers);
      const claimBody = await c.req.json().catch(() => ({}));

      const claimed = await store.claimChallengeForBrowser({
        challengeId,
        browserSecret,
        userAgentFamily: device.userAgentFamily,
        confirmCode: typeof claimBody?.code === "string" ? claimBody.code.slice(0, 32) : undefined,
        browserKey: browserKeyFor(c),
        now,
      });

      const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
      clearPairingCookie(c);
      c.header(
        "Set-Cookie",
        serializeHttpOnlyCookie(sessionCookieName(secure), claimed.sessionToken, {
          secure,
          maxAgeSeconds: Math.floor(WEB_SESSION_TTL_MS / 1000),
          sameSite: "Lax",
        }),
        { append: true },
      );

      const csrfToken = deriveCsrfToken(
        options.csrfSecret,
        claimed.session.id,
        sha256Hex(claimed.sessionToken),
      );

      return c.json({
        authenticated: true,
        csrfToken,
        session: claimed.session,
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  // MARK: - Browser Session & Logout Routes

  app.get("/api/auth/session", async (c) => {
    try {
      const auth = await resolveBrowserSession(c, true);
      if (!auth) {
        clearSessionCookies(c);
        return c.json({ authenticated: false });
      }
      const csrfToken = deriveCsrfToken(
        options.csrfSecret,
        auth.record.id,
        auth.record.sessionTokenHash,
      );
      return c.json({
        authenticated: true,
        csrfToken,
        session: toWebSessionSummary(auth.record),
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/auth/session/events", async (c) => {
    try {
      const auth = await resolveBrowserSession(c, false);
      if (!auth) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      const sessionId = auth.record.id;

      return streamSSE(c, async (stream) => {
        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });

        let closed = false;
        const emitRevoked = (ev: { sessionId: string; type: "revoked"; reason: string }) => {
          if (closed) return;
          closed = true;
          void stream
            .writeSSE({
              event: "revoked",
              data: JSON.stringify(ev),
            })
            .catch(() => {})
            .finally(() => {
              cleanup();
              resolveDone();
            });
        };

        // Subscribe synchronously before the initial writeSSE so revocation events cannot race.
        const unsubscribe = store.events.subscribeSession(sessionId, emitRevoked);

        // Detect mobile-initiated revocations made against Supabase Edge Functions in real time.
        const remoteSessionCheck = store.isDistributed
          ? setInterval(async () => {
              if (closed) return;
              try {
                // By id, never by this stream's cookie: the cookie may have been
                // rotated since the stream opened, and presenting the old token
                // would be treated as theft and revoke the session.
                const stillValid = store.isSessionActive
                  ? await store.isSessionActive(sessionId)
                  : true;
                if (!closed && !stillValid) {
                  emitRevoked({
                    sessionId,
                    type: "revoked",
                    reason: "mobile_revoked",
                  });
                }
              } catch {
                // Transient network error; retry on next tick
              }
            }, 4_000)
          : null;

        const heartbeat = setInterval(() => {
          void stream.writeSSE({ event: "ping", data: "{}" }).catch(() => {
            cleanup();
            resolveDone();
          });
        }, 25_000);

        const cleanup = () => {
          closed = true;
          clearInterval(heartbeat);
          if (remoteSessionCheck) clearInterval(remoteSessionCheck);
          unsubscribe();
        };

        stream.onAbort(() => {
          cleanup();
          resolveDone();
        });

        await stream.writeSSE({
          event: "connected",
          data: JSON.stringify({ sessionId }),
        });

        await donePromise;
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/auth/logout", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
        return c.json({ error: "Cross-origin logout rejected" }, 403);
      }
      const auth = await resolveBrowserSession(c, false);
      if (!auth) {
        clearSessionCookies(c);
        return c.json({ signedOut: true });
      }
      const csrfHeader = c.req.header("x-csrf-token");
      if (!verifySessionCsrf(options.csrfSecret, csrfHeader, auth)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
      // When the person has a passkey the browser only goes to sleep, so the
      // passkey can sign it back in; otherwise the session is revoked as before.
      let asleep = false;
      if (store.signOutSessionByBrowser) {
        asleep = (await store.signOutSessionByBrowser(auth.record, nowFn(), browserKeyFor(c))).asleep;
      } else {
        await store.revokeSessionByBrowser(auth.record, "browser_logout", nowFn());
      }
      clearSessionCookies(c);
      return c.json({ signedOut: true, passkeyKept: asleep });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  // MARK: - Passkeys
  // A passkey belongs to the person, wherever it was made (a browser or the
  // app). It wakes a browser that slept, and where the server keeps a waiting
  // school sign-in from the person's phone, signs a new browser in.

  const passkeysUnavailable = (c: any) =>
    c.json({ error: "Passkeys are not set up on this server", code: "passkeys_unavailable" }, 503);

  app.get("/api/auth/passkeys", (c) =>
    withWebSession(c, async (auth) => {
      if (!store.passkeyStatus) return c.json({ available: false, passkeys: [] });
      return c.json(await store.passkeyStatus(auth.record));
    }),
  );

  app.post("/api/auth/passkeys/register/options", (c) =>
    withMutatingWebSession(c, async (auth, now) => {
      if (!store.startPasskeyRegistration) return passkeysUnavailable(c);
      return c.json(await store.startPasskeyRegistration(auth.record, now));
    }),
  );

  app.post("/api/auth/passkeys/register", (c) =>
    withMutatingWebSession(c, async (auth, now) => {
      if (!store.finishPasskeyRegistration) return passkeysUnavailable(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const passkey = await store.finishPasskeyRegistration(
        auth.record,
        typeof body.challengeId === "string" ? body.challengeId : "",
        body.response,
        now,
      );
      return c.json({ passkey });
    }),
  );

  app.delete("/api/auth/passkeys/:id", (c) =>
    withMutatingWebSession(c, async (auth) => {
      if (!store.deletePasskey) return c.json({ deleted: false, credentialId: null }, 404);
      const result = await store.deletePasskey(auth.record, c.req.param("id"));
      return c.json(result, result.deleted ? 200 : 404);
    }),
  );

  app.post("/api/auth/passkeys/login/options", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
        return c.json({ error: "Cross-origin passkey request rejected" }, 403);
      }
      const now = nowFn();
      if (!passkeyLoginLimiter.allow(clientIpHash(c.req.raw), now.getTime())) {
        return c.json({ error: "Too many attempts. Try again shortly." }, 429);
      }
      if (!store.startPasskeyLogin) return passkeysUnavailable(c);
      return c.json(await store.startPasskeyLogin(now));
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/auth/passkeys/login", async (c) => {
    try {
      if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
        return c.json({ error: "Cross-origin passkey request rejected" }, 403);
      }
      const now = nowFn();
      if (!passkeyLoginLimiter.allow(clientIpHash(c.req.raw), now.getTime())) {
        return c.json({ error: "Too many attempts. Try again shortly." }, 429);
      }
      if (!store.finishPasskeyLogin) return passkeysUnavailable(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const device = parseBrowserDeviceMetadata(c.req.raw.headers);
      const claimed = await store.finishPasskeyLogin({
        challengeId: typeof body.challengeId === "string" ? body.challengeId : "",
        response: body.response,
        userAgentFamily: device.userAgentFamily,
        browserName: device.browserName,
        osName: device.osName,
        deviceLabel: device.deviceLabel,
        browserKey: browserKeyFor(c),
        now,
      });

      // The school may have signed the student out while the browser slept.
      // Find out now rather than on the first screen.
      const auth = await store.authenticateWebSession({
        sessionToken: claimed.sessionToken,
        userAgentFamily: device.userAgentFamily,
        allowRotation: false,
        now,
      });
      if (!auth) {
        return c.json({ error: "Session expired or revoked", code: "unauthenticated" }, 401);
      }
      try {
        await schoolProxy.checkSchoolSession(auth.record, now);
      } catch (error) {
        if (error instanceof ProviderReauthRequiredError) {
          return c.json({ error: error.message, code: "provider_reauth_required" }, 401);
        }
        // The school being down is no reason to keep the student out.
        console.warn(
          "[gradey-web] school check after passkey sign-in failed:",
          error instanceof Error ? error.message : error,
        );
      }

      const secure = isSecureRequest(c.req.raw, options.forceSecureCookies);
      c.header(
        "Set-Cookie",
        serializeHttpOnlyCookie(sessionCookieName(secure), claimed.sessionToken, {
          secure,
          maxAgeSeconds: Math.floor(WEB_SESSION_TTL_MS / 1000),
          sameSite: "Lax",
        }),
        { append: true },
      );
      const csrfToken = deriveCsrfToken(
        options.csrfSecret,
        claimed.session.id,
        sha256Hex(claimed.sessionToken),
      );
      return c.json({ authenticated: true, csrfToken, session: claimed.session });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  // MARK: - Mobile Linked-Devices Management & QR Authorization Routes

  app.get("/api/mobile/devices", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const devices = await store.listDevicesForUser(mobileUser.owner, nowFn());
      return c.json({ devices });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mobile/qr/inspect", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const now = nowFn();
      const rateKey = `${mobileUser.userId}:${clientIpHash(c.req.raw)}`;
      if (!mobileInspectLimiter.allow(rateKey, now.getTime())) {
        return c.json({ error: "Too many scan attempts. Wait a moment." }, 429);
      }

      const body = await c.req.json().catch(() => ({}));
      const challengeId = typeof body?.challengeId === "string" ? body.challengeId.trim() : "";
      const qrSecret = typeof body?.qrSecret === "string" ? body.qrSecret.trim() : "";
      if (!challengeId || !qrSecret) {
        return c.json({ error: "Invalid QR pairing payload" }, 422);
      }

      const preview = await store.inspectChallengeFromMobile({
        challengeId,
        qrSecret,
        userId: mobileUser.userId,
        now,
      });
      return c.json(preview);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mobile/qr/reject", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const body = await c.req.json().catch(() => ({}));
      const challengeId = typeof body?.challengeId === "string" ? body.challengeId.trim() : "";
      const qrSecret = typeof body?.qrSecret === "string" ? body.qrSecret.trim() : "";
      if (!challengeId || !qrSecret) {
        return c.json({ error: "Invalid QR pairing payload" }, 422);
      }
      await store.rejectChallengeFromMobile({
        challengeId,
        qrSecret,
        userId: mobileUser.userId,
        now: nowFn(),
      });
      return c.json({ rejected: true });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mobile/qr/approve", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      if (c.req.header("x-gradey-provider-session") !== "tokens-only-v1") {
        return c.json(
          { error: "Update Gradey to link a web device without sending passwords." },
          426,
        );
      }
      // The browser only gets the session with the code shown in the app, so a
      // QR or gradey://pair link from someone else can't take it.
      if (c.req.header("x-gradey-pairing-confirm") !== "code-v1") {
        return c.json({ error: "Update Gradey to link a web device." }, 426);
      }

      const body = await c.req.json().catch(() => ({}));
      if (containsProviderPassword(body)) {
        return c.json(
          { error: "School passwords cannot be transmitted to Gradey servers." },
          400,
        );
      }

      const challengeId = typeof body?.challengeId === "string" ? body.challengeId.trim() : "";
      const qrSecret = typeof body?.qrSecret === "string" ? body.qrSecret.trim() : "";
      if (!challengeId || !qrSecret) {
        return c.json({ error: "Invalid QR pairing payload" }, 422);
      }

      const provider = body?.provider;
      if (provider !== "bakalari" && provider !== "eduPage") {
        return c.json({ error: "Unsupported school provider" }, 422);
      }

      let safeBaseURL: string;
      let tokenSafeURL: string;
      try {
        safeBaseURL = requireSafeProviderURL(body?.base_url ?? body?.baseURL, "School URL");
        tokenSafeURL = requireSafeProviderURL(
          body?.token_payload?.baseURL ?? safeBaseURL,
          "Token school URL",
        );
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Invalid school URL" },
          422,
        );
      }

      if (!providerURLsMatch(safeBaseURL, tokenSafeURL)) {
        return c.json({ error: "School URL mismatch" }, 422);
      }
      try {
        requireProviderHost(provider, safeBaseURL);
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "Invalid school URL" },
          422,
        );
      }

      const tokenPayload =
        body?.token_payload && typeof body.token_payload === "object"
          ? (body.token_payload as Record<string, unknown>)
          : {};

      if (provider === "bakalari" && !hasDedicatedBakalariWebSession(tokenPayload)) {
        return c.json(
          { error: "A dedicated Bakaláři web session token family is required." },
          422,
        );
      }

      const { confirmationCode, confirmationExpiresAt, ...device } =
        await store.approveChallengeFromMobile(
        {
          challengeId,
          qrSecret,
          userId: mobileUser.userId,
          linkedAccountId:
            typeof body?.linked_account_id === "string" && body.linked_account_id.trim()
              ? body.linked_account_id.trim()
              : null,
          provider,
          providerUserId:
            typeof body?.provider_user_id === "string" ? body.provider_user_id : null,
          baseURL: safeBaseURL,
          studentName:
            typeof body?.student_name === "string" && body.student_name.trim()
              ? body.student_name.trim()
              : "Student",
          className: typeof body?.class_name === "string" ? body.class_name : null,
          schoolName: typeof body?.school_name === "string" ? body.school_name : null,
          tokenPayload,
        },
        nowFn(),
      );

      return c.json({
        device,
        ...(confirmationCode ? { confirmationCode, confirmationExpiresAt } : {}),
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/mobile/devices/:id", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const sessionId = c.req.param("id");
      const revoked = await store.revokeSessionForUser(
        mobileUser.owner,
        sessionId,
        "mobile_revoked",
        nowFn(),
      );
      if (!revoked) {
        return c.json({ error: "Linked device not found" }, 404);
      }
      return c.json({ revoked: true });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mobile/devices/revoke", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const body = await c.req.json().catch(() => ({}));
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) return c.json({ error: "Missing sessionId" }, 422);
      const revoked = await store.revokeSessionForUser(
        mobileUser.owner,
        sessionId,
        "mobile_revoked",
        nowFn(),
      );
      if (!revoked) {
        return c.json({ error: "Linked device not found" }, 404);
      }
      return c.json({ revoked: true });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mobile/devices/revoke-all", async (c) => {
    try {
      const mobileUser = await requireMobileAuth(c);
      const revokedCount = await store.revokeAllSessionsForUser(
        mobileUser.owner,
        "mobile_revoked_all",
        nowFn(),
      );
      return c.json({ revokedCount });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  // MARK: - Authenticated Read-Only School Data Routes (BFF)

  const withWebSession = async (
    c: any,
    handler: (auth: AuthenticatedWebSessionResult, now: Date) => Promise<Response>,
  ): Promise<Response> => {
    try {
      const now = nowFn();
      const auth = await resolveBrowserSession(c, true);
      if (!auth) {
        clearSessionCookies(c);
        return c.json({ error: "Session expired or revoked", code: "unauthenticated" }, 401);
      }
      await store.touchSessionActivity(auth.record, now);
      return await handler(auth, now);
    } catch (error) {
      if (error instanceof ProviderReauthRequiredError) {
        clearSessionCookies(c);
        return c.json(
          { error: error.message, code: "provider_reauth_required" },
          401,
        );
      }
      return handleApiError(c, error);
    }
  };

  app.get("/api/school/overview", (c) =>
    withWebSession(c, async (auth, now) => {
      const overview = await schoolProxy.fetchOverview(auth.record, now);
      return c.json(overview);
    }),
  );

  app.get("/api/school/marks", (c) =>
    withWebSession(c, async (auth, now) => {
      const marks = await schoolProxy.fetchMarks(auth.record, now);
      return c.json(marks);
    }),
  );

  app.get("/api/school/timetable", (c) =>
    withWebSession(c, async (auth, now) => {
      const rawKind = c.req.query("kind");
      const kind: TimetableKind = rawKind === "permanent" ? "permanent" : "weekly";
      const dateParam = c.req.query("date") ?? mondayOfWeek(now);
      const week = await schoolProxy.fetchTimetable(auth.record, dateParam, kind, now);
      return c.json(week);
    }),
  );

  // With per-subject rows estimated from the timetable when the school hides
  // them; the overview leaves that out to stay fast.
  app.get("/api/school/absences", (c) =>
    withWebSession(c, async (auth, now) => {
      const absences = await schoolProxy.fetchAbsences(auth.record, now);
      return c.json(await withSubjectAbsence(schoolProxy, auth.record, absences, now));
    }),
  );

  app.get("/api/school/homeworks", (c) =>
    withWebSession(c, async (auth, now) => {
      const from = c.req.query("from") ?? shiftIsoDays(pragueDateString(now), -14);
      const to = c.req.query("to") ?? shiftIsoDays(pragueDateString(now), 45);
      const homeworks = await schoolProxy.fetchHomeworks(auth.record, from, to, now);
      return c.json(homeworks);
    }),
  );

  app.get("/api/school/profile", (c) =>
    withWebSession(c, async (auth, now) => {
      const user = await schoolProxy.fetchUser(auth.record, now);
      return c.json({
        user,
        session: toWebSessionSummary(auth.record),
      });
    }),
  );

  // MARK: - Gradey ID Account Hub Routes (Profile, Linked Devices, Connected Services, Notifications, GDPR Export)

  const withMutatingWebSession = async (
    c: any,
    handler: (auth: AuthenticatedWebSessionResult, now: Date) => Promise<Response>,
  ): Promise<Response> => {
    if (!verifySameOriginRequest(c.req.raw, allowedOrigins)) {
      return c.json({ error: "Cross-origin mutation rejected" }, 403);
    }
    return await withWebSession(c, async (auth, now) => {
      const csrfHeader = c.req.header("x-csrf-token");
      if (!verifySessionCsrf(options.csrfSecret, csrfHeader, auth)) {
        return c.json({ error: "Invalid CSRF token" }, 403);
      }
      return await handler(auth, now);
    });
  };

  app.get("/api/account/hub", (c) =>
    withWebSession(c, async (auth, now) => {
      if (store.getAccountHub) {
        const hub = await store.getAccountHub(auth.record, now);
        return c.json(hub);
      }
      const devices = await store.listDevicesForUser(sessionOwner(auth.record), now);
      return c.json({
        profile: {
          id: auth.record.userId,
          email: null,
          fullName: null,
          avatarURL: null,
          activeSchoolAccountId: auth.record.linkedAccountId,
          createdAt: auth.record.createdAt,
        },
        linkedAccounts: [],
        notificationPreferences: {
          new_marks_enabled: true,
          lock_screen_detail: "mark_and_subject",
          quiet_hours_enabled: false,
          quiet_hours_start_minute: 1320,
          quiet_hours_end_minute: 360,
          quiet_hours_time_zone: "Europe/Prague",
          updated_at: null,
        },
        webDevices: devices,
        currentSessionId: auth.record.id,
      });
    }),
  );

  app.patch("/api/account/profile", (c) =>
    withMutatingWebSession(c, async (auth) => {
      if (!store.updateProfileName) {
        return c.json({ error: "Profile editing is not available in this store" }, 501);
      }
      const body = await c.req.json().catch(() => ({}));
      const fullName = typeof body?.fullName === "string" ? body.fullName : "";
      if (fullName.trim().length > 80) {
        return c.json({ error: "Name must be 80 characters or fewer." }, 422);
      }
      const profile = await store.updateProfileName(auth.record, fullName);
      return c.json({ profile });
    }),
  );

  app.patch("/api/account/notifications", (c) =>
    withMutatingWebSession(c, async (auth) => {
      if (!store.updateNotificationPreferences) {
        return c.json({ error: "Notification preferences are not available" }, 501);
      }
      const body = await c.req.json().catch(() => ({}));
      const notificationPreferences = await store.updateNotificationPreferences(
        auth.record,
        body ?? {},
      );
      return c.json({ notificationPreferences });
    }),
  );

  app.patch("/api/account/linked-accounts/:id", (c) =>
    withMutatingWebSession(c, async (auth) => {
      if (!store.updateLinkedAccountNotifications) {
        return c.json({ error: "Linked account settings are not available" }, 501);
      }
      const accountId = c.req.param("id");
      const body = await c.req.json().catch(() => ({}));
      const linkedAccount = await store.updateLinkedAccountNotifications(
        auth.record,
        accountId,
        Boolean(body?.notificationsEnabled),
      );
      return c.json({ linkedAccount });
    }),
  );

  app.delete("/api/account/web-sessions/:id", (c) =>
    withMutatingWebSession(c, async (auth, now) => {
      const targetId = c.req.param("id");
      const revoked = await store.revokeSessionForUser(
        sessionOwner(auth.record),
        targetId,
        targetId === auth.record.id ? "browser_logout" : "web_hub_revoked",
        now,
      );
      if (targetId === auth.record.id) {
        clearSessionCookies(c);
      }
      return c.json({ revoked, signedOutSelf: targetId === auth.record.id });
    }),
  );

  app.post("/api/account/web-sessions/revoke-all", (c) =>
    withMutatingWebSession(c, async (auth, now) => {
      const revokedCount = await store.revokeAllSessionsForUser(
        sessionOwner(auth.record),
        "web_hub_revoked_all",
        now,
      );
      clearSessionCookies(c);
      return c.json({ revokedCount, signedOutSelf: true });
    }),
  );

  app.get("/api/account/export", (c) =>
    withWebSession(c, async (auth) => {
      if (!store.exportUserData) {
        return c.json({ error: "Data export is not available in this store" }, 501);
      }
      const exportPayload = await store.exportUserData(auth.record);
      return c.json({ exportPayload });
    }),
  );

  return app;
}

function handleApiError(c: any, error: unknown): Response {
  if (error instanceof PairingStoreError) {
    return c.json({ error: error.message, code: error.code }, error.statusCode);
  }
  // Internal messages (database, fetch, parser) stay in the server log.
  console.error("[gradey-web] request failed:", error instanceof Error ? error.message : error);
  return c.json({ error: "Internal server error" }, 500);
}
