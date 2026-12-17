// One Gradey passkey per person, for the web and the app.
//
// A passkey belongs to the person, whichever device made it. It signs in:
// * on the web: it wakes the sleeping session of the browser it is used in, or
//   opens a new one from the waiting school sign-in;
// * in the app on a new device: it takes over the waiting school sign-in, and
//   with passkey-sign-in also signs in to Gradey ID.
// The waiting school sign-in ("slot") is a Bakaláři token family a device with
// the school password made and parked here. School passwords never reach the
// server: slots hold tokens only, and any body with a password is refused.
import { alertDeviceLabel, type PasskeyAlert } from "./passkey-alerts.ts";
import {
  hasDedicatedBakalariRestoreSession,
  sanitizeProviderSecret,
} from "./provider-secret.ts";
import { providerURLsMatch, requireSafeProviderURL } from "./provider-url.ts";
import { canonicalSchoolBaseURL } from "./school-account-identity.ts";
import {
  credentialIdOf,
  newWebAuthnUserId,
  type PasskeyRelyingParty,
  passkeyRegistrationOptions,
  type StoredPasskeyCredential,
  userHandleOf,
  verifyPasskeyLogin,
} from "./webauthn.ts";

/** Enough for a phone, a laptop and a few browsers with their own managers. */
export const MAX_PASSKEYS_PER_USER = 10;

export type PasskeyOrigin = "web" | "app";

export interface GradeyPasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: string;
  sign_count: number;
  transports: string[];
  webauthn_user_id: string;
  device_type: string | null;
  backed_up: boolean;
  created_from: PasskeyOrigin;
  web_session_id: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface NewGradeyPasskey {
  user_id: string;
  credential_id: string;
  public_key: string;
  sign_count: number;
  transports: string[];
  webauthn_user_id: string;
  device_type: string;
  backed_up: boolean;
  created_from: PasskeyOrigin;
  web_session_id: string | null;
}

export interface SchoolSignInSlotRow {
  id: string;
  user_id: string;
  linked_account_id: string;
  secret_id: string | null;
  armed_at: string | null;
  disarm_reason: string | null;
  last_used_at: string | null;
}

export type LinkedAccountRow = Record<string, unknown> & {
  id: string;
  user_id: string;
  provider: string;
  base_url: string | null;
  display_name: string;
  school_name: string | null;
};

export interface TakenSchoolSignIn {
  linkedAccountId: string;
  payload: Record<string, unknown>;
}

export interface GradeyPasskeyStore {
  listPasskeys(userId: string): Promise<GradeyPasskeyRow[]>;
  findPasskey(credentialId: string): Promise<GradeyPasskeyRow | null>;
  /** The person's WebAuthn user handle; made on first use. */
  userHandle(userId: string): Promise<string>;
  /** "exists" when the credential is saved already. */
  insertPasskey(passkey: NewGradeyPasskey): Promise<GradeyPasskeyRow | "exists">;
  recordUse(passkeyId: string, counter: number, backedUp: boolean, nowIso: string): Promise<void>;
  deletePasskey(passkeyId: string, userId: string): Promise<GradeyPasskeyRow | null>;
  linkedAccounts(userId: string): Promise<LinkedAccountRow[]>;
  listSlots(userId: string): Promise<SchoolSignInSlotRow[]>;
  checkIn(userId: string, nowIso: string): Promise<void>;
  /** Parks a token family; false when one is parked already. */
  arm(userId: string, linkedAccountId: string, payload: Record<string, unknown>): Promise<boolean>;
  /** Hands the parked family over and forgets it. */
  take(userId: string): Promise<TakenSchoolSignIn | null | "busy">;
  /** Forgets every parked family of the person (no passkey left to guard them). */
  dropSlots(userId: string): Promise<void>;
}

export interface PasskeyChallengeRow {
  id: string;
  user_id: string | null;
  challenge: string;
  purpose: "register" | "restore" | "login";
  linked_account_id: string | null;
  webauthn_user_id: string | null;
  /** Hash of the caller's IP for login challenges, for a per-client rate limit. */
  client_hash?: string | null;
}

export interface PasskeyChallengeStore {
  insertChallenge(challenge: Omit<PasskeyChallengeRow, "id"> & { expires_at: string }): Promise<string>;
  /** Marks the challenge used and returns it, or null when unknown, used or expired. */
  consumeChallenge(
    id: string,
    userId: string | null,
    purpose: PasskeyChallengeRow["purpose"],
    nowIso: string,
  ): Promise<PasskeyChallengeRow | null>;
  /** Login challenges made since the given time, from one client when given, for rate limits. */
  countLoginChallengesSince?(sinceIso: string, clientHash?: string | null): Promise<number>;
}

/**
 * Rollout gate, read from SCHOOL_PASSKEY_USER_IDS: a comma-separated list of
 * Gradey user ids, or "*" for everyone. Unset or empty lets nobody in. It
 * covers everything a waiting school sign-in does: making one, and signing in
 * on a new browser or device with it.
 */
export function schoolPasskeysAllowedFor(value: string | undefined, userId: string): boolean {
  const trimmed = (value ?? "").trim();
  if (trimmed === "*") return true;
  const wanted = userId.trim().toLowerCase();
  if (!wanted) return false;
  return trimmed
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .some((id) => id === wanted);
}

export function credentialOf(row: GradeyPasskeyRow): StoredPasskeyCredential {
  return {
    id: row.credential_id,
    publicKey: row.public_key,
    counter: Number(row.sign_count ?? 0),
    transports: Array.isArray(row.transports) ? row.transports.map(String) : [],
  };
}

/** What the web and the app show about one passkey. */
export function passkeySummary(row: GradeyPasskeyRow, currentWebSessionId?: string | null) {
  return {
    id: row.id,
    createdFrom: row.created_from,
    thisBrowser: currentWebSessionId != null && row.web_session_id === currentWebSessionId,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    backedUp: row.backed_up === true,
  };
}

/**
 * Registration options for a new passkey of the person: their one user handle,
 * and every passkey they have excluded, so a passkey manager that already
 * holds one says so instead of making another.
 */
export async function personalRegistrationOptions(
  rp: PasskeyRelyingParty,
  store: GradeyPasskeyStore,
  userId: string,
  name: string,
) {
  const existing = await store.listPasskeys(userId);
  if (existing.length >= MAX_PASSKEYS_PER_USER) return { limit: true as const };
  const webauthnUserId = await store.userHandle(userId);
  const label = shortText(name, 48) || "Gradey";
  const options = await passkeyRegistrationOptions(rp, {
    webauthnUserId,
    userName: `${label} · Gradey`,
    userDisplayName: label,
    exclude: existing.map(credentialOf),
  });
  return { limit: false as const, options, webauthnUserId };
}

export type AssertionResult =
  | { ok: true; passkey: GradeyPasskeyRow; counter: number; backedUp: boolean }
  | { ok: false; status: number; code: "passkey_invalid" | "passkey_unknown"; credentialId: string | null };

/**
 * Checks a passkey sign-in against the stored passkey. With `userId` only
 * that person's passkeys count. Records the use when it holds.
 */
export async function verifyPasskeyAssertion(
  rp: PasskeyRelyingParty,
  store: GradeyPasskeyStore,
  input: { response: unknown; expectedChallenge: string; userId?: string; nowIso: string },
): Promise<AssertionResult> {
  const credentialId = credentialIdOf(input.response);
  if (!credentialId) return { ok: false, status: 400, code: "passkey_invalid", credentialId: null };
  const passkey = await store.findPasskey(credentialId);
  if (!passkey || (input.userId != null && passkey.user_id !== input.userId)) {
    return { ok: false, status: 404, code: "passkey_unknown", credentialId };
  }
  const handle = userHandleOf(input.response);
  const verified = handle && handle !== passkey.webauthn_user_id ? null : await verifyPasskeyLogin(rp, {
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    credential: credentialOf(passkey),
  });
  if (!verified) return { ok: false, status: 401, code: "passkey_invalid", credentialId };
  await store.recordUse(passkey.id, verified.newCounter, verified.backedUp, input.nowIso);
  return { ok: true, passkey, counter: verified.newCounter, backedUp: verified.backedUp };
}

/** The school tokens a device sent for parking, or null if they don't fit the account. */
export function restorePayload(
  raw: unknown,
  account: LinkedAccountRow,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.provider !== "bakalari" || account.provider !== "bakalari" || !account.base_url) return null;
  let baseURL: string;
  try {
    baseURL = canonicalSchoolBaseURL(requireSafeProviderURL(record.baseURL, "Token school URL"));
    if (!providerURLsMatch(baseURL, canonicalSchoolBaseURL(account.base_url))) return null;
  } catch {
    return null;
  }
  const payload = sanitizeProviderSecret({ ...record, baseURL });
  // Polling and web markers never travel with a parked family.
  delete payload.pollingSessionEstablishedAt;
  delete payload.webSessionEstablishedAt;
  return hasDedicatedBakalariRestoreSession(payload) ? payload : null;
}

/** A parked family, marked as the web session family it becomes. */
export function webSessionPayload(payload: Record<string, unknown>, nowIso: string): Record<string, unknown> {
  const result = sanitizeProviderSecret(payload);
  delete result.restoreSessionEstablishedAt;
  delete result.pollingSessionEstablishedAt;
  result.webSessionEstablishedAt = nowIso;
  return result;
}

/** The part of a handover the app stores as its school session. */
export function schoolHandover(payload: Record<string, unknown>) {
  return {
    provider: "bakalari",
    baseURL: stringValue(payload.baseURL),
    accessToken: stringValue(payload.accessToken),
    refreshToken: stringValue(payload.refreshToken),
    tokenType: stringValue(payload.tokenType) || "Bearer",
    expiresAt: stringValue(payload.expiresAt),
  };
}

export function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function shortText(value: unknown, max: number) {
  return stringValue(value).replace(/\s+/g, " ").slice(0, max);
}

export { newWebAuthnUserId };

// ---------------------------------------------------------------------------
// Web sign-in with a passkey.

export interface WebDevice {
  userAgentFamily: string;
  browserName: string;
  osName: string;
  deviceLabel: string;
}

export interface ClaimedWebSession {
  sessionToken: string;
  csrfToken: string;
  session: Record<string, unknown>;
}

export interface WebPasskeyLoginDeps {
  rp: PasskeyRelyingParty;
  store: GradeyPasskeyStore;
  consumeChallenge(): Promise<{ challenge: string } | null>;
  /**
   * A sleeping session of the person that this browser may wake: the one with
   * this browser's key, else the one the passkey was saved in. Null when none
   * is asleep, live and on this system. `byKey` says this browser's own key
   * matched; without it the browser may be another one, and the person is told.
   */
  findSleepingSession(
    userId: string,
    browserKeyHash: string | null,
    hintSessionId: string | null,
    device: WebDevice,
  ): Promise<{ id: string; byKey: boolean } | null>;
  wakeSession(sessionId: string, browserKeyHash: string | null, device: WebDevice): Promise<ClaimedWebSession | null>;
  createSessionFromSchoolSignIn(input: {
    userId: string;
    account: LinkedAccountRow;
    payload: Record<string, unknown>;
    browserKeyHash: string | null;
    device: WebDevice;
  }): Promise<ClaimedWebSession>;
  /** Whether the person may use a waiting school sign-in (rollout gate). */
  schoolSignInAllowed(userId: string): boolean;
  /** Asks the person's devices with the password to park a new family. */
  requestRearm(userId: string): Promise<void>;
  nowIso: string;
  /** Tells the person's iPhones and iPads that a browser was signed in. */
  notify(userId: string, alert: PasskeyAlert): Promise<void>;
}

export type WebPasskeyLoginResult =
  | { ok: true; claimed: ClaimedWebSession; via: "woken" | "school_sign_in" }
  | { ok: false; status: number; code: string; error: string; credentialId?: string | null };

export async function finishWebPasskeyLogin(
  deps: WebPasskeyLoginDeps,
  input: { response: unknown; browserKeyHash: string | null; device: WebDevice },
): Promise<WebPasskeyLoginResult> {
  const challenge = await deps.consumeChallenge();
  if (!challenge) {
    return { ok: false, status: 410, code: "passkey_challenge_expired", error: "The passkey request expired. Try again." };
  }
  const assertion = await verifyPasskeyAssertion(deps.rp, deps.store, {
    response: input.response,
    expectedChallenge: challenge.challenge,
    nowIso: deps.nowIso,
  });
  if (!assertion.ok) {
    return assertion.code === "passkey_unknown"
      ? {
        ok: false,
        status: 404,
        code: "passkey_unknown",
        error: "This passkey no longer signs in to Gradey",
        credentialId: assertion.credentialId,
      }
      : { ok: false, status: assertion.status, code: "passkey_invalid", error: "The passkey could not be verified" };
  }
  const userId = assertion.passkey.user_id;

  // This browser slept: wake its own session, it keeps its own school tokens.
  const sleeping = await deps.findSleepingSession(
    userId,
    input.browserKeyHash,
    assertion.passkey.web_session_id,
    input.device,
  );
  if (sleeping) {
    const woken = await deps.wakeSession(sleeping.id, input.browserKeyHash, input.device);
    if (woken) {
      // Woken by the passkey's old hint rather than this browser's own key:
      // it may be another browser, so the person hears about it.
      if (!sleeping.byKey) {
        await deps.notify(userId, { event: "web_sign_in", device: alertDeviceLabel(input.device.deviceLabel) });
      }
      return { ok: true, claimed: woken, via: "woken" };
    }
  }

  // A passkey added in Gradey for Web proves only the browser session it was
  // saved in, which a QR link can hand to someone else. It may wake that
  // session, but never opens a new one from the waiting school sign-in.
  if (assertion.passkey.created_from !== "app" || !deps.schoolSignInAllowed(userId)) {
    return {
      ok: false,
      status: 409,
      code: "passkey_no_browser",
      error: "This browser isn't linked yet. Sign in with a QR code.",
    };
  }
  const taken = await deps.store.take(userId);
  if (taken === "busy") {
    return {
      ok: false,
      status: 409,
      code: "passkey_busy",
      error: "The school sign-in is being refreshed. Try again in a moment.",
    };
  }
  if (!taken) {
    await deps.requestRearm(userId);
    return {
      ok: false,
      status: 409,
      code: "passkey_not_ready",
      error: "Your school sign-in isn't ready yet. Open Gradey on your iPhone and try again.",
    };
  }
  const account = (await deps.store.linkedAccounts(userId)).find((row) => row.id === taken.linkedAccountId);
  if (!account) {
    await deps.requestRearm(userId);
    return {
      ok: false,
      status: 409,
      code: "passkey_not_ready",
      error: "Your school sign-in isn't ready yet. Open Gradey on your iPhone and try again.",
    };
  }
  const claimed = await deps.createSessionFromSchoolSignIn({
    userId,
    account,
    payload: webSessionPayload(taken.payload, deps.nowIso),
    browserKeyHash: input.browserKeyHash,
    device: input.device,
  });
  await deps.requestRearm(userId);
  await deps.notify(userId, { event: "web_sign_in", device: alertDeviceLabel(input.device.deviceLabel) });
  return { ok: true, claimed, via: "school_sign_in" };
}
