import { randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { toLinkedAccount, toNotificationPreferences } from "../_shared/account-settings.ts";
import { adminClient, providerSecretKey } from "../_shared/client.ts";
import { errorResponse, handleOptions, json } from "../_shared/http.ts";
import {
  defaultNotificationPreferences,
  parseNotificationPreferences,
} from "../_shared/notification-delivery.ts";
import { sanitizeProviderSecret } from "../_shared/provider-secret.ts";
import { signSessionAssertion, verifySessionAssertion } from "../_shared/session-assertion.ts";
import {
  credentialIdOf,
  newWebAuthnUserId,
  PASSKEY_CHALLENGE_TTL_MS,
  PASSKEY_IDLE_TTL_MS,
  passkeyLoginOptions,
  passkeyRegistrationOptions,
  passkeyRelyingPartyFromEnv,
  userHandleOf,
  verifyPasskeyLogin,
  verifyPasskeyRegistration,
} from "../_shared/webauthn.ts";

const QR_CHALLENGE_TTL_MS = 60 * 1000;
// Matches the web server's own store: an unused session ends after two weeks,
// well before the 30-day absolute lifetime.
const WEB_SESSION_IDLE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const WEB_SESSION_ROTATION_INTERVAL_MS = 15 * 60 * 1000;
const ROTATED_TOKEN_GRACE_MS = 30 * 1000;
const MAX_CONFIRM_CODE_ATTEMPTS = 5;
// Same 30-day lifetime web-linked-devices gives a freshly approved session.
const WEB_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PASSKEYS_PER_SESSION = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireGatewaySecret(req: Request): Response | null {
  const expected = Deno.env.get("WEB_BFF_GATEWAY_SECRET") ?? "";
  const provided = req.headers.get("x-gradey-bff-secret") ?? "";
  if (!expected || expected.length < 32 || !provided) {
    return json({ error: "Unauthorized gateway request" }, 401);
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return json({ error: "Unauthorized gateway request" }, 401);
  }
  return null;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function safeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

function extractOsToken(family: string): string {
  const parts = family.split(":");
  return (parts[1] ?? "unknown").toLowerCase();
}

function userAgentOsCompatible(expectedFamily: string, actualFamily: string): boolean {
  const expectedOs = extractOsToken(expectedFamily);
  const actualOs = extractOsToken(actualFamily);
  if (expectedOs === "unknown" || actualOs === "unknown") return true;
  return expectedOs === actualOs;
}

function mapChallenge(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    qrSecretHash: String(row.qr_secret_hash),
    browserBindingHash: String(row.browser_binding_hash),
    userAgentFamily: String(row.user_agent_family),
    browserName: String(row.browser_name),
    osName: String(row.os_name),
    deviceLabel: String(row.device_label),
    ipHash: row.ip_hash ? String(row.ip_hash) : null,
    status: String(row.status),
    scannerUserId: row.scanner_user_id ? String(row.scanner_user_id) : null,
    webSessionId: row.web_session_id ? String(row.web_session_id) : null,
    failedAttempts: Number(row.failed_attempts ?? 0),
    createdAt: String(row.created_at),
    scannedAt: row.scanned_at ? String(row.scanned_at) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    claimedAt: row.claimed_at ? String(row.claimed_at) : null,
    expiresAt: String(row.expires_at),
    // The hash itself never leaves the gateway.
    requiresCode: typeof row.confirm_code_hash === "string" &&
      row.confirm_code_hash.length > 0,
  };
}

function mapSession(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    linkedAccountId: row.linked_account_id ? String(row.linked_account_id) : null,
    provider: String(row.provider),
    providerUserId: row.provider_user_id ? String(row.provider_user_id) : null,
    baseURL: String(row.base_url),
    studentName: String(row.student_name),
    className: row.class_name ? String(row.class_name) : null,
    schoolName: row.school_name ? String(row.school_name) : null,
    sessionTokenHash: String(row.session_token_hash),
    previousSessionTokenHash: row.previous_session_token_hash
      ? String(row.previous_session_token_hash)
      : null,
    previousTokenGraceUntil: row.previous_token_grace_until
      ? String(row.previous_token_grace_until)
      : null,
    csrfTokenHash: String(row.csrf_token_hash),
    userAgentFamily: String(row.user_agent_family),
    browserName: String(row.browser_name),
    osName: String(row.os_name),
    deviceLabel: String(row.device_label),
    createdAt: String(row.created_at),
    lastActiveAt: String(row.last_active_at),
    rotatedAt: String(row.rotated_at),
    expiresAt: String(row.expires_at),
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    revokeReason: row.revoke_reason ? String(row.revoke_reason) : null,
    passkeyUntil: row.passkey_until ? String(row.passkey_until) : null,
  };
}

/** The session can still be woken by one of its passkeys. */
function hasLivePasskey(s: { passkeyUntil: string | null }, nowMs: number): boolean {
  return s.passkeyUntil != null && Date.parse(s.passkeyUntil) > nowMs;
}

function toSessionSummary(s: ReturnType<typeof mapSession>) {
  return {
    id: s.id,
    provider: s.provider,
    studentName: s.studentName,
    className: s.className,
    schoolName: s.schoolName,
    baseURL: s.baseURL,
    browserName: s.browserName,
    osName: s.osName,
    deviceLabel: s.deviceLabel,
    firstLoginAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    expiresAt: s.expiresAt,
  };
}

function toLinkedWebDevice(s: ReturnType<typeof mapSession>, nowMs: number) {
  const passkey = hasLivePasskey(s, nowMs);
  const expiresAt = passkey && Date.parse(s.passkeyUntil!) > Date.parse(s.expiresAt)
    ? s.passkeyUntil!
    : s.expiresAt;
  return {
    id: s.id,
    provider: s.provider,
    studentName: s.studentName,
    className: s.className,
    schoolName: s.schoolName,
    browserName: s.browserName,
    // Released app builds show osName under the browser; the suffix tells them
    // this browser can sign back in without the phone.
    osName: passkey ? `${s.osName} · passkey` : s.osName,
    deviceLabel: s.deviceLabel,
    firstLoginAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    expiresAt,
    hasPasskey: passkey,
  };
}

/** Linked browsers worth listing: live sessions and sleeping ones a passkey can wake. */
function linkedSessionsFilter(nowIso: string): string {
  return `expires_at.gt."${nowIso}",passkey_until.gt."${nowIso}"`;
}

function toPasskeySummary(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    createdAt: String(row.created_at),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    backedUp: row.backed_up === true,
  };
}

function passkeysUnavailable(): Response {
  return json({ error: "Passkeys are not set up on this server", code: "passkeys_unavailable" }, 503);
}

function passkeyUnknown(credentialId: string | null): Response {
  return json(
    { error: "This passkey no longer signs in to Gradey", code: "passkey_unknown", credentialId },
    404,
  );
}

function shortText(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return (text || fallback).slice(0, 120);
}

/**
 * Puts a session with a live passkey to sleep: its session token stops working
 * and it counts as expired, but the school tokens stay for the passkey.
 */
async function sleepWebSession(
  supabase: ReturnType<typeof adminClient>,
  sessionId: string,
  nowIso: string,
) {
  const { error } = await supabase
    .from("web_sessions")
    .update({
      session_token_hash: await sha256Hex(generateOpaqueToken(32)),
      csrf_token_hash: await sha256Hex(generateOpaqueToken(32)),
      previous_session_token_hash: null,
      previous_token_grace_until: null,
      expires_at: nowIso,
    })
    .eq("id", sessionId)
    .is("revoked_at", null);
  if (error) throw error;
}

async function insertPasskeyChallenge(
  supabase: ReturnType<typeof adminClient>,
  row: {
    challenge: string;
    purpose: "register" | "login";
    web_session_id?: string;
    webauthn_user_id?: string;
  },
  nowMs: number,
): Promise<string> {
  // Old challenges are useless; clearing them here keeps the table small.
  await supabase
    .from("web_passkey_challenges")
    .delete()
    .lt("expires_at", new Date(nowMs - 60_000).toISOString());
  const { data, error } = await supabase
    .from("web_passkey_challenges")
    .insert({ ...row, expires_at: new Date(nowMs + PASSKEY_CHALLENGE_TTL_MS).toISOString() })
    .select("id")
    .single();
  if (error || !data) throw error ?? new Error("Failed to start the passkey request");
  return String(data.id);
}

/** Uses up a passkey challenge once; null when it is unknown, used or too old. */
async function consumePasskeyChallenge(
  supabase: ReturnType<typeof adminClient>,
  challengeId: unknown,
  purpose: "register" | "login",
  sessionId: string | null,
  nowIso: string,
): Promise<Record<string, unknown> | null> {
  if (typeof challengeId !== "string" || !UUID_PATTERN.test(challengeId)) return null;
  let query = supabase
    .from("web_passkey_challenges")
    .update({ used_at: nowIso })
    .eq("id", challengeId)
    .eq("purpose", purpose)
    .is("used_at", null)
    .gt("expires_at", nowIso);
  query = sessionId ? query.eq("web_session_id", sessionId) : query.is("web_session_id", null);
  const { data, error } = await query.select("*").maybeSingle();
  if (error) throw error;
  return data ?? null;
}

function passkeyChallengeExpired(): Response {
  return json({ error: "The passkey request expired. Try again.", code: "passkey_challenge_expired" }, 410);
}

async function fetchAllOwnedRows(
  supabase: ReturnType<typeof adminClient>,
  table: string,
  userID: string,
  columns: string,
) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  while (true) {
    let query = supabase
      .from(table)
      .select(columns)
      .eq("user_id", userID)
      .order("id", { ascending: true })
      .limit(500);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error) throw error;
    const page = (data ?? []) as unknown as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < 500) break;
    const nextCursor = page.at(-1)?.id;
    if (typeof nextCursor !== "string" || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  return rows;
}

type Actor = { userId: string; sessionId: string | null };

/**
 * Who a session-scoped call acts for. The ids come from the session assertion
 * this gateway signed when the session cookie authenticated, or, where
 * `allowMobile`, from the app's Gradey ID token. Never from ids the BFF sends:
 * the shared gateway secret alone must not be able to name a user or session.
 */
async function resolveActor(
  supabase: ReturnType<typeof adminClient>,
  body: Record<string, unknown>,
  nowMs: number,
  allowMobile = false,
): Promise<Actor | null> {
  const claims = verifySessionAssertion(providerSecretKey(), body.assertion, nowMs);
  if (claims) {
    const { data, error } = await supabase
      .from("web_sessions")
      .select("id,expires_at")
      .eq("id", claims.sessionId)
      .eq("user_id", claims.userId)
      .is("revoked_at", null)
      .maybeSingle();
    if (error) throw error;
    if (!data || Date.parse(String(data.expires_at)) <= nowMs) return null;
    return { userId: claims.userId, sessionId: claims.sessionId };
  }
  const mobileToken = body.mobileAccessToken;
  if (allowMobile && typeof mobileToken === "string" && mobileToken && mobileToken.length <= 8192) {
    const { data, error } = await supabase.auth.getUser(mobileToken);
    if (error || !data.user) return null;
    return { userId: data.user.id, sessionId: null };
  }
  return null;
}

function sessionRevoked(): Response {
  return json({ error: "Session is no longer active", code: "session_revoked" }, 401);
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  const authErr = requireGatewaySecret(req);
  if (authErr) return authErr;

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    const supabase = adminClient();
    const body = await req.json();
    const action = typeof body?.action === "string" ? body.action : "";
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    if (action === "create-challenge") {
      const expiresAt = new Date(nowMs + QR_CHALLENGE_TTL_MS).toISOString();
      const { data, error } = await supabase
        .from("web_pairing_challenges")
        .insert({
          qr_secret_hash: String(body.qrSecretHash ?? ""),
          browser_binding_hash: String(body.browserBindingHash ?? ""),
          user_agent_family: String(body.userAgentFamily ?? "unknown:unknown"),
          browser_name: String(body.browserName ?? "Browser"),
          os_name: String(body.osName ?? "Desktop"),
          device_label: String(body.deviceLabel ?? "Browser"),
          ip_hash: body.ipHash ? String(body.ipHash) : null,
          status: "pending",
          expires_at: expiresAt,
        })
        .select("*")
        .single();
      if (error || !data) throw error ?? new Error("Failed to create challenge");
      return json({ challenge: mapChallenge(data) });
    }

    if (action === "get-challenge") {
      const challengeId = String(body.challengeId ?? "");
      const browserSecret = typeof body.browserSecret === "string" ? body.browserSecret : "";
      const { data, error } = await supabase
        .from("web_pairing_challenges")
        .select("*")
        .eq("id", challengeId)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return json({ error: "Challenge not found", code: "challenge_not_found" }, 404);
      }
      const challenge = mapChallenge(data);
      if (!browserSecret) {
        return json(
          { error: "Pairing challenge is bound to a different browser session", code: "browser_binding_mismatch" },
          403,
        );
      }
      const computedBinding = await sha256Hex(browserSecret);
      if (!safeHexEqual(computedBinding, challenge.browserBindingHash)) {
        return json(
          { error: "Pairing challenge is bound to a different browser session", code: "browser_binding_mismatch" },
          403,
        );
      }
      if (
        Date.parse(challenge.expiresAt) <= nowMs &&
        (challenge.status === "pending" || challenge.status === "scanned")
      ) {
        await supabase
          .from("web_pairing_challenges")
          .update({ status: "expired" })
          .eq("id", challenge.id);
        challenge.status = "expired";
      }
      return json({ challenge });
    }

    if (action === "claim-challenge") {
      const challengeId = String(body.challengeId ?? "");
      const browserSecret = typeof body.browserSecret === "string" ? body.browserSecret : "";
      const userAgentFamily = String(body.userAgentFamily ?? "unknown:unknown");

      const { data, error } = await supabase
        .from("web_pairing_challenges")
        .select("*")
        .eq("id", challengeId)
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return json({ error: "Challenge not found", code: "challenge_not_found" }, 404);
      }
      const challenge = mapChallenge(data);
      const computedBinding = browserSecret ? await sha256Hex(browserSecret) : "";
      if (!computedBinding || !safeHexEqual(computedBinding, challenge.browserBindingHash)) {
        return json(
          { error: "Pairing challenge is bound to a different browser session", code: "browser_binding_mismatch" },
          403,
        );
      }

      if (challenge.status === "claimed" || challenge.claimedAt != null) {
        if (challenge.webSessionId && challenge.scannerUserId) {
          await supabase.rpc("revoke_web_session", {
            p_user_id: challenge.scannerUserId,
            p_session_id: challenge.webSessionId,
            p_reason: "challenge_replay_detected",
          });
        }
        return json({ error: "Pairing challenge already claimed", code: "challenge_already_claimed" }, 409);
      }
      if (Date.parse(challenge.expiresAt) + 30_000 <= nowMs) {
        return json({ error: "Pairing challenge expired", code: "challenge_expired" }, 410);
      }
      if (challenge.status !== "approved" || !challenge.webSessionId) {
        return json({ error: "Challenge not approved yet", code: "challenge_not_approved" }, 409);
      }
      if (!userAgentOsCompatible(challenge.userAgentFamily, userAgentFamily)) {
        return json({ error: "Browser environment mismatch", code: "environment_mismatch" }, 403);
      }

      if (challenge.requiresCode) {
        const confirmCode = typeof body.confirmCode === "string"
          ? body.confirmCode.replace(/\D/g, "")
          : "";
        if (confirmCode.length !== 6) {
          return json(
            { error: "Enter the code shown in Gradey", code: "confirmation_code_required" },
            409,
          );
        }
        // Reserve the attempt before comparing, so parallel guesses cannot
        // share one slot.
        const usedAttempts = Number(data.confirm_failed_attempts ?? 0);
        const { data: reserved, error: reserveErr } = await supabase
          .from("web_pairing_challenges")
          .update({ confirm_failed_attempts: usedAttempts + 1 })
          .eq("id", challenge.id)
          .eq("status", "approved")
          .eq("confirm_failed_attempts", usedAttempts)
          .lt("confirm_failed_attempts", MAX_CONFIRM_CODE_ATTEMPTS)
          .select("id")
          .maybeSingle();
        if (reserveErr) throw reserveErr;
        if (!reserved) {
          return json(
            { error: "Too many attempts. Try again shortly.", code: "confirmation_code_busy" },
            429,
          );
        }
        const providedHash = await sha256Hex(`${challenge.id}:${confirmCode}`);
        if (!safeHexEqual(providedHash, String(data.confirm_code_hash))) {
          const attemptsLeft = MAX_CONFIRM_CODE_ATTEMPTS - (usedAttempts + 1);
          if (attemptsLeft <= 0) {
            await supabase
              .from("web_pairing_challenges")
              .update({ status: "expired" })
              .eq("id", challenge.id);
            if (challenge.scannerUserId) {
              await supabase.rpc("revoke_web_session", {
                p_user_id: challenge.scannerUserId,
                p_session_id: challenge.webSessionId,
                p_reason: "confirmation_code_failed",
              });
            }
            return json(
              { error: "Too many wrong codes. Scan a new QR code.", code: "confirmation_code_locked" },
              410,
            );
          }
          return json(
            { error: "That code does not match", code: "confirmation_code_invalid", attemptsLeft },
            403,
          );
        }
      }

      const { data: claimed, error: claimErr } = await supabase
        .from("web_pairing_challenges")
        .update({ status: "claimed", claimed_at: nowIso })
        .eq("id", challenge.id)
        .eq("status", "approved")
        .is("claimed_at", null)
        .select("*")
        .maybeSingle();

      if (claimErr || !claimed) {
        return json({ error: "Pairing challenge already claimed", code: "challenge_already_claimed" }, 409);
      }

      const sessionToken = generateOpaqueToken(32);
      const csrfToken = generateOpaqueToken(32);
      const sessionTokenHash = await sha256Hex(sessionToken);
      const csrfTokenHash = await sha256Hex(csrfToken);

      const { data: updatedSession, error: sessErr } = await supabase
        .from("web_sessions")
        .update({
          session_token_hash: sessionTokenHash,
          csrf_token_hash: csrfTokenHash,
          last_active_at: nowIso,
          rotated_at: nowIso,
        })
        .eq("id", challenge.webSessionId)
        .is("revoked_at", null)
        .select("*")
        .maybeSingle();

      if (sessErr || !updatedSession) {
        return json({ error: "Web session is unavailable", code: "session_revoked" }, 410);
      }

      return json({
        claimed: {
          sessionToken,
          csrfToken,
          session: toSessionSummary(mapSession(updatedSession)),
        },
      });
    }

    if (action === "authenticate-session") {
      const sessionToken = typeof body.sessionToken === "string" ? body.sessionToken : "";
      const userAgentFamily = String(body.userAgentFamily ?? "unknown:unknown");
      const allowRotation = body.allowRotation === true;
      if (!sessionToken) return json({ result: null });

      const incomingHash = await sha256Hex(sessionToken);
      let { data: row } = await supabase
        .from("web_sessions")
        .select("*")
        .eq("session_token_hash", incomingHash)
        .is("revoked_at", null)
        .maybeSingle();

      let matchedPreviousGrace = false;
      if (!row) {
        const prev = await supabase
          .from("web_sessions")
          .select("*")
          .eq("previous_session_token_hash", incomingHash)
          .is("revoked_at", null)
          .maybeSingle();
        if (prev.data) {
          const graceUntil = prev.data.previous_token_grace_until
            ? Date.parse(String(prev.data.previous_token_grace_until))
            : 0;
          if (graceUntil > nowMs) {
            row = prev.data;
            matchedPreviousGrace = true;
          } else {
            await supabase.rpc("revoke_web_session", {
              p_user_id: String(prev.data.user_id),
              p_session_id: String(prev.data.id),
              p_reason: "rotated_token_reuse",
            });
            return json({ result: null });
          }
        }
      }

      if (!row) return json({ result: null });
      const session = mapSession(row);
      const withAssertion = (record: ReturnType<typeof mapSession>) => ({
        ...record,
        gatewayAssertion: signSessionAssertion(
          providerSecretKey(),
          { sessionId: record.id, userId: record.userId },
          nowMs,
        ),
      });

      if (
        Date.parse(session.expiresAt) <= nowMs ||
        Date.parse(session.lastActiveAt) + WEB_SESSION_IDLE_TTL_MS <= nowMs
      ) {
        if (hasLivePasskey(session, nowMs)) {
          await sleepWebSession(supabase, session.id, nowIso);
        } else {
          await supabase.rpc("revoke_web_session", {
            p_user_id: session.userId,
            p_session_id: session.id,
            p_reason: "session_expired",
          });
        }
        return json({ result: null });
      }

      if (!userAgentOsCompatible(session.userAgentFamily, userAgentFamily)) {
        return json({ result: null });
      }

      if (
        allowRotation &&
        !matchedPreviousGrace &&
        Date.parse(session.rotatedAt) + WEB_SESSION_ROTATION_INTERVAL_MS <= nowMs
      ) {
        const nextToken = generateOpaqueToken(32);
        const nextCsrf = generateOpaqueToken(32);
        const graceUntil = new Date(nowMs + ROTATED_TOKEN_GRACE_MS).toISOString();
        const { data: rotated } = await supabase
          .from("web_sessions")
          .update({
            previous_session_token_hash: session.sessionTokenHash,
            previous_token_grace_until: graceUntil,
            session_token_hash: await sha256Hex(nextToken),
            csrf_token_hash: await sha256Hex(nextCsrf),
            rotated_at: nowIso,
            last_active_at: nowIso,
          })
          .eq("id", session.id)
          .is("revoked_at", null)
          .select("*")
          .maybeSingle();
        if (rotated) {
          return json({
            result: {
              record: withAssertion(mapSession(rotated)),
              rotatedSessionToken: nextToken,
              rotatedCsrfToken: nextCsrf,
            },
          });
        }
      }

      return json({ result: { record: withAssertion(session) } });
    }

    // Liveness by id, for the web server's open event streams. A stream holds
    // the cookie it was opened with; re-authenticating that token after a
    // rotation would look like token theft and revoke a healthy session.
    if (action === "session-active") {
      const sessionId = String(body.sessionId ?? "");
      const { data: session, error } = await supabase
        .from("web_sessions")
        .select("id,expires_at")
        .eq("id", sessionId)
        .is("revoked_at", null)
        .maybeSingle();
      if (error) throw error;
      const active = !!session && Date.parse(String(session.expires_at)) > Date.now();
      return json({ active });
    }

    if (action === "read-secret") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return json({ secret: null });
      const { data: session } = await supabase
        .from("web_sessions")
        .select("secret_id,expires_at")
        .eq("id", actor.sessionId)
        .is("revoked_at", null)
        .maybeSingle();
      if (!session?.secret_id) return json({ secret: null });
      // An expired session's school tokens are as dead as a revoked one's.
      if (!session.expires_at || new Date(session.expires_at).getTime() <= Date.now()) {
        return json({ secret: null });
      }

      const { data: secret, error } = await supabase.rpc("read_provider_secret", {
        p_secret_id: session.secret_id,
        p_key: providerSecretKey(),
      });
      if (error || !secret) return json({ secret: null });
      return json({ secret });
    }

    if (action === "update-secret") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const sessionId = actor.sessionId;
      const userId = actor.userId;
      const payload = (body.payload ?? {}) as Record<string, unknown>;
      const { data: session } = await supabase
        .from("web_sessions")
        .select("secret_id")
        .eq("id", sessionId)
        .eq("user_id", userId)
        .is("revoked_at", null)
        .maybeSingle();
      if (!session?.secret_id) {
        return json({ error: "Session is no longer active", code: "session_revoked" }, 401);
      }
      const { error } = await supabase.rpc("update_provider_secret", {
        p_secret_id: session.secret_id,
        p_user_id: userId,
        p_payload: sanitizeProviderSecret(payload),
        p_key: providerSecretKey(),
      });
      if (error) throw error;
      return json({ updated: true });
    }

    if (action === "touch-session") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return json({ ok: false });
      const sessionId = actor.sessionId;
      await supabase
        .from("web_sessions")
        .update({ last_active_at: nowIso })
        .eq("id", sessionId)
        .is("revoked_at", null);
      return json({ ok: true });
    }

    if (action === "revoke-session") {
      const actor = await resolveActor(supabase, body, nowMs);
      const reason = typeof body.reason === "string" ? body.reason : "browser_logout";
      if (actor?.sessionId) {
        await supabase.rpc("revoke_web_session", {
          p_user_id: actor.userId,
          p_session_id: actor.sessionId,
          p_reason: reason,
        });
      }
      return json({ revoked: true });
    }

    // Signing out keeps a browser that has a passkey linked, asleep, so the
    // passkey can sign it back in. Without a passkey it is revoked as before.
    if (action === "sign-out-session") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return json({ signedOut: true, asleep: false });
      const { data: row, error } = await supabase
        .from("web_sessions")
        .select("*")
        .eq("id", actor.sessionId)
        .is("revoked_at", null)
        .maybeSingle();
      if (error) throw error;
      if (row && hasLivePasskey(mapSession(row), nowMs)) {
        await sleepWebSession(supabase, actor.sessionId, nowIso);
        return json({ signedOut: true, asleep: true });
      }
      await supabase.rpc("revoke_web_session", {
        p_user_id: actor.userId,
        p_session_id: actor.sessionId,
        p_reason: "browser_logout",
      });
      return json({ signedOut: true, asleep: false });
    }

    if (action === "passkey-list") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const { data, error } = await supabase
        .from("web_passkeys")
        .select("id,created_at,last_used_at,backed_up")
        .eq("web_session_id", actor.sessionId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return json({
        available: passkeyRelyingPartyFromEnv((name) => Deno.env.get(name)) !== null,
        passkeys: (data ?? []).map(toPasskeySummary),
      });
    }

    if (action === "passkey-register-options") {
      const rp = passkeyRelyingPartyFromEnv((name) => Deno.env.get(name));
      if (!rp) return passkeysUnavailable();
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const [{ data: row, error: rowErr }, { data: existing, error: existingErr }] = await Promise.all([
        supabase.from("web_sessions").select("*").eq("id", actor.sessionId).maybeSingle(),
        supabase
          .from("web_passkeys")
          .select("credential_id,public_key,sign_count,transports,webauthn_user_id")
          .eq("web_session_id", actor.sessionId),
      ]);
      if (rowErr) throw rowErr;
      if (existingErr) throw existingErr;
      if (!row) return sessionRevoked();
      const passkeys = existing ?? [];
      if (passkeys.length >= MAX_PASSKEYS_PER_SESSION) {
        return json({ error: "This browser already has enough passkeys", code: "passkey_limit" }, 409);
      }
      const session = mapSession(row);
      const webauthnUserId = typeof passkeys[0]?.webauthn_user_id === "string"
        ? passkeys[0].webauthn_user_id
        : newWebAuthnUserId();
      const options = await passkeyRegistrationOptions(rp, {
        webauthnUserId,
        userName: `${session.studentName} · ${session.deviceLabel}`,
        userDisplayName: session.studentName,
        exclude: passkeys.map((passkey) => ({
          id: String(passkey.credential_id),
          publicKey: String(passkey.public_key),
          counter: Number(passkey.sign_count ?? 0),
          transports: Array.isArray(passkey.transports) ? passkey.transports.map(String) : [],
        })),
      });
      const challengeId = await insertPasskeyChallenge(supabase, {
        challenge: options.challenge,
        purpose: "register",
        web_session_id: actor.sessionId,
        webauthn_user_id: webauthnUserId,
      }, nowMs);
      return json({ challengeId, options });
    }

    if (action === "passkey-register-verify") {
      const rp = passkeyRelyingPartyFromEnv((name) => Deno.env.get(name));
      if (!rp) return passkeysUnavailable();
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const challenge = await consumePasskeyChallenge(
        supabase,
        body.challengeId,
        "register",
        actor.sessionId,
        nowIso,
      );
      if (!challenge) return passkeyChallengeExpired();
      const verified = await verifyPasskeyRegistration(rp, {
        response: body.response,
        expectedChallenge: String(challenge.challenge),
      });
      if (!verified) {
        return json({ error: "The passkey could not be verified", code: "passkey_invalid" }, 400);
      }
      const { data: inserted, error: insertErr } = await supabase
        .from("web_passkeys")
        .insert({
          user_id: actor.userId,
          web_session_id: actor.sessionId,
          credential_id: verified.credentialId,
          public_key: verified.publicKey,
          sign_count: verified.counter,
          transports: verified.transports,
          webauthn_user_id: String(challenge.webauthn_user_id),
          device_type: verified.deviceType,
          backed_up: verified.backedUp,
        })
        .select("id,created_at,last_used_at,backed_up")
        .single();
      if (insertErr || !inserted) {
        if (insertErr?.code === "23505") {
          return json({ error: "This passkey is already saved", code: "passkey_exists" }, 409);
        }
        throw insertErr ?? new Error("Failed to save the passkey");
      }
      const { error: untilErr } = await supabase
        .from("web_sessions")
        .update({ passkey_until: new Date(nowMs + PASSKEY_IDLE_TTL_MS).toISOString() })
        .eq("id", actor.sessionId)
        .is("revoked_at", null);
      if (untilErr) throw untilErr;
      return json({ passkey: toPasskeySummary(inserted) });
    }

    if (action === "passkey-delete") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const passkeyId = typeof body.passkeyId === "string" ? body.passkeyId : "";
      if (!UUID_PATTERN.test(passkeyId)) return json({ deleted: false }, 404);
      const { data: deleted, error } = await supabase
        .from("web_passkeys")
        .delete()
        .eq("id", passkeyId)
        .eq("web_session_id", actor.sessionId)
        .select("credential_id")
        .maybeSingle();
      if (error) throw error;
      if (!deleted) return json({ deleted: false }, 404);
      const { count, error: countErr } = await supabase
        .from("web_passkeys")
        .select("id", { count: "exact", head: true })
        .eq("web_session_id", actor.sessionId);
      if (countErr) throw countErr;
      if (!count) {
        await supabase
          .from("web_sessions")
          .update({ passkey_until: null })
          .eq("id", actor.sessionId);
      }
      return json({ deleted: true, credentialId: String(deleted.credential_id) });
    }

    if (action === "passkey-login-options") {
      const rp = passkeyRelyingPartyFromEnv((name) => Deno.env.get(name));
      if (!rp) return passkeysUnavailable();
      const options = await passkeyLoginOptions(rp);
      const challengeId = await insertPasskeyChallenge(supabase, {
        challenge: options.challenge,
        purpose: "login",
      }, nowMs);
      return json({ challengeId, options });
    }

    // Wakes the browser session a passkey belongs to. Only a signature from
    // that passkey over a fresh challenge does it; the gateway secret alone
    // cannot.
    if (action === "passkey-login-verify") {
      const rp = passkeyRelyingPartyFromEnv((name) => Deno.env.get(name));
      if (!rp) return passkeysUnavailable();
      const challenge = await consumePasskeyChallenge(supabase, body.challengeId, "login", null, nowIso);
      if (!challenge) return passkeyChallengeExpired();
      const credentialId = credentialIdOf(body.response);
      if (!credentialId) {
        return json({ error: "The passkey could not be verified", code: "passkey_invalid" }, 400);
      }
      const { data: passkey, error: passkeyErr } = await supabase
        .from("web_passkeys")
        .select("*")
        .eq("credential_id", credentialId)
        .maybeSingle();
      if (passkeyErr) throw passkeyErr;
      if (!passkey) {
        // The browser's passkey list also holds the Gradey app's passkeys
        // (same domain). Say so, so the web never asks to delete one of them.
        const { data: appPasskey, error: appErr } = await supabase
          .from("school_passkeys")
          .select("id")
          .eq("credential_id", credentialId)
          .maybeSingle();
        if (appErr) throw appErr;
        if (appPasskey) {
          return json({ error: "This passkey belongs to the Gradey app", code: "passkey_for_app" }, 409);
        }
        return passkeyUnknown(credentialId);
      }
      const { data: row, error: rowErr } = await supabase
        .from("web_sessions")
        .select("*")
        .eq("id", String(passkey.web_session_id))
        .is("revoked_at", null)
        .maybeSingle();
      if (rowErr) throw rowErr;
      if (!row) return passkeyUnknown(credentialId);

      const handle = userHandleOf(body.response);
      const verified = handle && handle !== String(passkey.webauthn_user_id)
        ? null
        : await verifyPasskeyLogin(rp, {
          response: body.response,
          expectedChallenge: String(challenge.challenge),
          credential: {
            id: credentialId,
            publicKey: String(passkey.public_key),
            counter: Number(passkey.sign_count ?? 0),
            transports: Array.isArray(passkey.transports) ? passkey.transports.map(String) : [],
          },
        });
      if (!verified) {
        return json({ error: "The passkey could not be verified", code: "passkey_invalid" }, 401);
      }

      const session = mapSession(row);
      if (!hasLivePasskey(session, nowMs) || !row.secret_id) {
        await supabase.rpc("revoke_web_session", {
          p_user_id: session.userId,
          p_session_id: session.id,
          p_reason: row.secret_id ? "passkey_expired" : "missing_secret",
        });
        return json(
          { error: "This passkey has expired. Sign in with a QR code.", code: "passkey_expired", credentialId },
          410,
        );
      }
      const userAgentFamily = shortText(body.userAgentFamily, "unknown:unknown");
      if (!userAgentOsCompatible(session.userAgentFamily, userAgentFamily)) {
        return json(
          { error: "This passkey belongs to a browser on another system", code: "passkey_wrong_device" },
          403,
        );
      }

      await supabase
        .from("web_passkeys")
        .update({
          sign_count: verified.newCounter,
          backed_up: verified.backedUp,
          last_used_at: nowIso,
        })
        .eq("id", String(passkey.id));

      const sessionToken = generateOpaqueToken(32);
      const csrfToken = generateOpaqueToken(32);
      const { data: woken, error: wakeErr } = await supabase
        .from("web_sessions")
        .update({
          session_token_hash: await sha256Hex(sessionToken),
          csrf_token_hash: await sha256Hex(csrfToken),
          previous_session_token_hash: null,
          previous_token_grace_until: null,
          user_agent_family: userAgentFamily,
          browser_name: shortText(body.browserName, session.browserName),
          device_label: shortText(body.deviceLabel, session.deviceLabel),
          last_active_at: nowIso,
          rotated_at: nowIso,
          expires_at: new Date(nowMs + WEB_SESSION_TTL_MS).toISOString(),
          passkey_until: new Date(nowMs + PASSKEY_IDLE_TTL_MS).toISOString(),
        })
        .eq("id", session.id)
        .is("revoked_at", null)
        .select("*")
        .maybeSingle();
      if (wakeErr) throw wakeErr;
      if (!woken) return passkeyUnknown(credentialId);
      return json({
        claimed: {
          sessionToken,
          csrfToken,
          session: toSessionSummary(mapSession(woken)),
        },
      });
    }

    if (action === "revoke-user-session") {
      const actor = await resolveActor(supabase, body, nowMs, true);
      if (!actor) return sessionRevoked();
      const userId = actor.userId;
      const sessionId = String(body.targetSessionId ?? "");
      const reason = typeof body.reason === "string" ? body.reason : "web_hub_revoked";
      if (!userId || !sessionId) return json({ revoked: false }, 422);
      const { data, error } = await supabase.rpc("revoke_web_session", {
        p_user_id: userId,
        p_session_id: sessionId,
        p_reason: reason,
      });
      if (error) throw error;
      return json({ revoked: Boolean(data) });
    }

    if (action === "revoke-all-user-sessions") {
      const actor = await resolveActor(supabase, body, nowMs, true);
      if (!actor) return sessionRevoked();
      const userId = actor.userId;
      const reason = typeof body.reason === "string" ? body.reason : "web_hub_revoked_all";
      if (!userId) return json({ revokedCount: 0 }, 422);
      const { data, error } = await supabase.rpc("revoke_all_web_sessions", {
        p_user_id: userId,
        p_reason: reason,
      });
      if (error) throw error;
      return json({ revokedCount: Number(data ?? 0) });
    }

    if (action === "list-user-devices") {
      const actor = await resolveActor(supabase, body, nowMs, true);
      if (!actor) return sessionRevoked();
      const userId = actor.userId;
      const { data, error } = await supabase
        .from("web_sessions")
        .select("*")
        .eq("user_id", userId)
        .is("revoked_at", null)
        .or(linkedSessionsFilter(nowIso))
        .order("last_active_at", { ascending: false });
      if (error) throw error;
      return json({
        devices: (data ?? []).map((r) => toLinkedWebDevice(mapSession(r), nowMs)),
      });
    }

    if (action === "get-account-hub") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const userId = actor.userId;
      const currentSessionId = actor.sessionId;

      const [profileRes, authUserRes, accountsRes, prefsRes, sessionsRes] =
        await Promise.all([
          supabase
            .from("profiles")
            .select("id,email,full_name,avatar_url,active_school_account_id,created_at,updated_at")
            .eq("id", userId)
            .maybeSingle(),
          supabase.auth.admin.getUserById(userId),
          supabase
            .from("linked_accounts")
            .select(
              "id,provider,provider_user_id,display_name,school_name,canteen_name,status,notifications_enabled,last_polled_at,last_synced_at,action_required_reason,created_at",
            )
            .eq("user_id", userId)
            .order("created_at", { ascending: true }),
          supabase
            .from("notification_preferences")
            .select("*")
            .eq("user_id", userId)
            .maybeSingle(),
          supabase
            .from("web_sessions")
            .select("*")
            .eq("user_id", userId)
            .is("revoked_at", null)
            .or(linkedSessionsFilter(nowIso))
            .order("last_active_at", { ascending: false }),
        ]);

      if (profileRes.error) throw profileRes.error;
      if (accountsRes.error) throw accountsRes.error;
      if (prefsRes.error) throw prefsRes.error;
      if (sessionsRes.error) throw sessionsRes.error;

      let prefs = prefsRes.data;
      if (!prefs) {
        const { data: createdPrefs, error: upsertErr } = await supabase
          .from("notification_preferences")
          .upsert({ user_id: userId, ...defaultNotificationPreferences }, { onConflict: "user_id" })
          .select("*")
          .single();
        if (!upsertErr && createdPrefs) prefs = createdPrefs;
      }

      const authUser = authUserRes.data?.user;
      const metaFullName =
        typeof authUser?.user_metadata?.full_name === "string"
          ? authUser.user_metadata.full_name.trim()
          : typeof authUser?.user_metadata?.name === "string"
            ? authUser.user_metadata.name.trim()
            : null;
      const metaAvatar =
        typeof authUser?.user_metadata?.avatar_url === "string"
          ? authUser.user_metadata.avatar_url
          : null;

      return json({
        hub: {
          profile: {
            id: userId,
            email: profileRes.data?.email ?? authUser?.email ?? null,
            fullName: profileRes.data?.full_name ?? metaFullName ?? null,
            avatarURL: profileRes.data?.avatar_url ?? metaAvatar ?? null,
            activeSchoolAccountId: profileRes.data?.active_school_account_id ?? null,
            createdAt: profileRes.data?.created_at ?? authUser?.created_at ?? null,
          },
          linkedAccounts: (accountsRes.data ?? []).map(toLinkedAccount),
          notificationPreferences: toNotificationPreferences(prefs),
          webDevices: (sessionsRes.data ?? []).map((r) => toLinkedWebDevice(mapSession(r), nowMs)),
          currentSessionId,
        },
      });
    }

    if (action === "update-profile-name") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const userId = actor.userId;
      const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
      if (!userId) return json({ error: "Missing userId" }, 422);
      if (fullName.length > 80) {
        return json({ error: "Name must be 80 characters or fewer." }, 422);
      }

      const authRes = await supabase.auth.admin.getUserById(userId);
      const email = authRes.data?.user?.email ?? null;
      const existingMeta =
        authRes.data?.user?.user_metadata && typeof authRes.data.user.user_metadata === "object"
          ? authRes.data.user.user_metadata
          : {};

      await supabase.auth.admin.updateUserById(userId, {
        user_metadata: { ...existingMeta, full_name: fullName || null },
      });

      const { data: updatedProfile, error: profErr } = await supabase
        .from("profiles")
        .upsert(
          {
            id: userId,
            email,
            full_name: fullName || null,
            updated_at: nowIso,
          },
          { onConflict: "id" },
        )
        .select("id,email,full_name,avatar_url,active_school_account_id,created_at")
        .single();
      if (profErr) throw profErr;

      return json({
        profile: {
          id: userId,
          email: updatedProfile.email ?? email,
          fullName: updatedProfile.full_name ?? (fullName || null),
          avatarURL: updatedProfile.avatar_url ?? null,
          activeSchoolAccountId: updatedProfile.active_school_account_id ?? null,
          createdAt: updatedProfile.created_at ?? null,
        },
      });
    }

    if (action === "update-notification-preferences") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const userId = actor.userId;
      const input =
        body.preferences && typeof body.preferences === "object"
          ? (body.preferences as Record<string, unknown>)
          : {};
      if (!userId) return json({ error: "Missing userId" }, 422);

      const { data: current, error: curErr } = await supabase
        .from("notification_preferences")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();
      if (curErr) throw curErr;

      let parsed;
      try {
        parsed = parseNotificationPreferences(input, current ?? undefined);
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : "Invalid notification preferences" },
          422,
        );
      }

      const { data: saved, error: saveErr } = await supabase
        .from("notification_preferences")
        .upsert({ user_id: userId, ...parsed, updated_at: nowIso }, { onConflict: "user_id" })
        .select("*")
        .single();
      if (saveErr) throw saveErr;
      return json({ notificationPreferences: toNotificationPreferences(saved) });
    }

    if (action === "update-linked-account-notifications") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const userId = actor.userId;
      const accountId = String(body.accountId ?? "");
      const enabled = Boolean(body.notificationsEnabled);
      if (!userId || !accountId) return json({ error: "Missing parameters" }, 422);

      const { data: updated, error: updErr } = await supabase
        .from("linked_accounts")
        .update({ notifications_enabled: enabled, updated_at: nowIso })
        .eq("id", accountId)
        .eq("user_id", userId)
        .select(
          "id,provider,provider_user_id,display_name,school_name,canteen_name,status,notifications_enabled,last_polled_at,last_synced_at,action_required_reason",
        )
        .maybeSingle();
      if (updErr) throw updErr;
      if (!updated) return json({ error: "Linked account not found" }, 404);
      return json({ linkedAccount: toLinkedAccount(updated) });
    }

    if (action === "export-user-data") {
      const actor = await resolveActor(supabase, body, nowMs);
      if (!actor?.sessionId) return sessionRevoked();
      const userId = actor.userId;
      if (!userId) return json({ error: "Missing userId" }, 422);

      const [
        profile,
        preferences,
        linkedAccounts,
        webSessions,
        markFingerprints,
        newMarkEvents,
        gradeHistory,
        auditLogs,
        webPasskeys,
      ] = await Promise.all([
        supabase
          .from("profiles")
          .select("id,email,full_name,avatar_url,active_school_account_id,created_at,updated_at")
          .eq("id", userId)
          .maybeSingle(),
        supabase.from("notification_preferences").select("*").eq("user_id", userId).maybeSingle(),
        fetchAllOwnedRows(
          supabase,
          "linked_accounts",
          userId,
          "id,user_id,provider,provider_user_id,base_url,display_name,school_name,canteen_name,status,notifications_enabled,last_polled_at,last_synced_at,next_poll_at,failure_count,action_required_reason,created_at,updated_at",
        ),
        fetchAllOwnedRows(
          supabase,
          "web_sessions",
          userId,
          "id,user_id,linked_account_id,provider,provider_user_id,base_url,student_name,class_name,school_name,browser_name,os_name,device_label,created_at,last_active_at,rotated_at,expires_at,revoked_at,revoke_reason,passkey_until",
        ),
        fetchAllOwnedRows(
          supabase,
          "mark_fingerprints",
          userId,
          "id,user_id,linked_account_id,provider,subject_id,provider_mark_id,fingerprint,source,first_seen_at",
        ),
        fetchAllOwnedRows(
          supabase,
          "new_mark_events",
          userId,
          "id,user_id,linked_account_id,fingerprint_id,provider,subject_id,subject_abbrev,subject_name,mark_text,notification_title,notification_body,created_at,delivered_at,delivery_due_at,quiet_hours_deferred_at,quiet_delivery_key,delivery_targets_created_at,delivery_attempt_count,last_attempt_at,last_delivery_error,suppressed_at,suppression_reason",
        ),
        fetchAllOwnedRows(
          supabase,
          "grade_history_events",
          userId,
          "id,user_id,linked_account_id,provider,subject_id,subject_abbrev,subject_name,average_value,mark_count,average_delta,mark_count_delta,event_type,captured_at,created_at",
        ),
        fetchAllOwnedRows(
          supabase,
          "account_audit_logs",
          userId,
          "id,user_id,linked_account_id,event_name,metadata,created_at",
        ),
        fetchAllOwnedRows(
          supabase,
          "web_passkeys",
          userId,
          "id,user_id,web_session_id,device_type,backed_up,created_at,last_used_at",
        ),
      ]);

      return json({
        exportPayload: {
          schemaVersion: 2,
          exportedAt: nowIso,
          profile: profile.data,
          linkedAccounts,
          webSessions,
          webPasskeys,
          notificationPreferences: preferences.data,
          markFingerprints,
          newMarkEvents,
          gradeHistoryEvents: gradeHistory,
          accountAuditLogs: auditLogs,
        },
      });
    }

    return json({ error: "Unknown gateway action" }, 400);
  } catch (error) {
    return errorResponse(error, "Web BFF gateway failed");
  }
});
