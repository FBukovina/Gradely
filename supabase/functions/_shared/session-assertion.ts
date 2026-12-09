import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

/**
 * Proof that the web BFF holds a live browser session.
 *
 * The gateway signs one when a session cookie authenticates and accepts it back
 * on every later call for that session. The key is derived from
 * PROVIDER_SECRET_KEY, which never leaves Supabase, so the shared
 * WEB_BFF_GATEWAY_SECRET alone cannot name an arbitrary user or session.
 */
export const SESSION_ASSERTION_TTL_MS = 15 * 60 * 1000;

const MAX_ASSERTION_LENGTH = 1024;

export interface SessionAssertionClaims {
  sessionId: string;
  userId: string;
}

function assertionKey(rootKey: string): Buffer {
  return createHmac("sha256", rootKey)
    .update("gradey-web-session-assertion-v1")
    .digest();
}

function mac(rootKey: string, payload: string): Buffer {
  return createHmac("sha256", assertionKey(rootKey)).update(payload).digest();
}

export function signSessionAssertion(
  rootKey: string,
  claims: SessionAssertionClaims,
  nowMs: number,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      sid: claims.sessionId,
      uid: claims.userId,
      exp: nowMs + SESSION_ASSERTION_TTL_MS,
    }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${mac(rootKey, payload).toString("base64url")}`;
}

export function verifySessionAssertion(
  rootKey: string,
  assertion: unknown,
  nowMs: number,
): SessionAssertionClaims | null {
  if (typeof assertion !== "string" || assertion.length > MAX_ASSERTION_LENGTH) return null;
  const parts = assertion.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, signature] = parts;

  const expected = mac(rootKey, payload);
  const provided = Buffer.from(signature, "base64url");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return null;
  }

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (
    claims?.v !== 1 ||
    typeof claims.sid !== "string" || !claims.sid ||
    typeof claims.uid !== "string" || !claims.uid ||
    typeof claims.exp !== "number" || claims.exp <= nowMs
  ) {
    return null;
  }
  return { sessionId: claims.sid, userId: claims.uid };
}
