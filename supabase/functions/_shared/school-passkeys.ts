// Passkey sign-in to the school on a new device, for the Gradey app.
//
// A device that holds the school password makes its own Bakaláři token family
// (it signs in to the school directly) and sends the server only those tokens.
// The server keeps the family encrypted next to a passkey. On a new device the
// user signs in to Gradey ID, then with the passkey, and the server hands the
// family over and forgets it. School passwords never reach this code: any body
// that carries a password field is refused outright.
import { toLinkedAccount } from "./account-settings.ts";
import {
  containsProviderPassword,
  hasDedicatedBakalariRestoreSession,
  sanitizeProviderSecret,
} from "./provider-secret.ts";
import { providerURLsMatch, requireSafeProviderURL } from "./provider-url.ts";
import { canonicalSchoolBaseURL } from "./school-account-identity.ts";
import {
  credentialIdOf,
  newWebAuthnUserId,
  PASSKEY_CHALLENGE_TTL_MS,
  type PasskeyRelyingParty,
  passkeyLoginOptions,
  passkeyRegistrationOptions,
  type StoredPasskeyCredential,
  userHandleOf,
  verifyPasskeyLogin,
  verifyPasskeyRegistration,
} from "./webauthn.ts";

/** Same cap as linked school accounts: one passkey per school account. */
export const MAX_SCHOOL_PASSKEYS_PER_USER = 8;
/** The header every app build that never uploads passwords sends. */
export const TOKENS_ONLY_HEADER = "x-gradey-provider-session";
export const TOKENS_ONLY_VALUE = "tokens-only-v1";

export interface SchoolPasskeyRow {
  id: string;
  user_id: string;
  linked_account_id: string;
  credential_id: string;
  public_key: string;
  sign_count: number;
  transports: string[];
  webauthn_user_id: string;
  device_type: string | null;
  backed_up: boolean;
  secret_id: string | null;
  armed_at: string | null;
  disarm_reason: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface SchoolPasskeyChallengeRow {
  id: string;
  user_id: string;
  challenge: string;
  purpose: "register" | "restore";
  linked_account_id: string | null;
  webauthn_user_id: string | null;
}

export type LinkedAccountRow = Record<string, unknown> & {
  id: string;
  user_id: string;
  provider: string;
  base_url: string | null;
  display_name: string;
  school_name: string | null;
};

export interface NewSchoolPasskey {
  user_id: string;
  linked_account_id: string;
  credential_id: string;
  public_key: string;
  sign_count: number;
  transports: string[];
  webauthn_user_id: string;
  device_type: string;
  backed_up: boolean;
}

export interface SchoolPasskeyStore {
  listPasskeys(userId: string): Promise<SchoolPasskeyRow[]>;
  checkIn(userId: string, nowIso: string): Promise<void>;
  linkedAccounts(userId: string): Promise<LinkedAccountRow[]>;
  insertChallenge(challenge: Omit<SchoolPasskeyChallengeRow, "id"> & { expires_at: string }): Promise<string>;
  /** Marks the challenge used and returns it, or null when unknown, used or expired. */
  consumeChallenge(
    id: string,
    userId: string,
    purpose: SchoolPasskeyChallengeRow["purpose"],
    nowIso: string,
  ): Promise<SchoolPasskeyChallengeRow | null>;
  /** "exists" when the credential or the school account already has a passkey. */
  insertPasskey(passkey: NewSchoolPasskey): Promise<SchoolPasskeyRow | "exists">;
  recordUse(passkeyId: string, counter: number, backedUp: boolean, nowIso: string): Promise<void>;
  /** Parks a token family; false when one is parked already. */
  arm(passkeyId: string, userId: string, payload: Record<string, unknown>): Promise<boolean>;
  /** Hands the parked family over and forgets it. */
  take(passkeyId: string, userId: string): Promise<Record<string, unknown> | null | "busy">;
  deletePasskey(passkeyId: string, userId: string): Promise<SchoolPasskeyRow | null>;
}

export interface SchoolPasskeyContext {
  store: SchoolPasskeyStore;
  rp: PasskeyRelyingParty | null;
  userId: string;
  /** False while the user is not on the rollout list; see schoolPasskeysAllowedFor. */
  allowed: boolean;
  now: Date;
  headers: Headers;
}

/**
 * Rollout gate, read from SCHOOL_PASSKEY_USER_IDS: a comma-separated list of
 * Gradey user ids, or "*" for everyone. Unset or empty lets nobody in, so the
 * feature stays dark until someone is named.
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

export interface SchoolPasskeyResult {
  status: number;
  body: Record<string, unknown>;
}

const ok = (body: Record<string, unknown>): SchoolPasskeyResult => ({ status: 200, body });
const fail = (status: number, code: string, error: string): SchoolPasskeyResult => ({
  status,
  body: { error, code },
});

export async function handleSchoolPasskeyAction(
  ctx: SchoolPasskeyContext,
  action: string,
  body: Record<string, unknown>,
): Promise<SchoolPasskeyResult> {
  // Whatever the action: a request that carries a password is refused, so a
  // careless client can never get one stored by accident.
  if (containsProviderPassword(body)) {
    return fail(426, "password_not_accepted", "School passwords are never accepted. Update Gradey.");
  }
  const rp = ctx.rp;
  if (!rp || !ctx.allowed) {
    return action === "status"
      ? ok({ available: false, passkeys: [] })
      : fail(503, "passkeys_unavailable", "Passkeys are not set up on this server");
  }
  const nowIso = ctx.now.toISOString();

  switch (action) {
    case "status": {
      await ctx.store.checkIn(ctx.userId, nowIso);
      return ok({ available: true, passkeys: await summaries(ctx) });
    }

    case "register-options": {
      const account = await schoolAccount(ctx, stringValue(body.linkedAccountId));
      if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
      if (account.provider !== "bakalari") {
        return fail(422, "unsupported_school", "Passkeys work with Bakaláři schools");
      }
      const existing = await ctx.store.listPasskeys(ctx.userId);
      if (existing.some((row) => row.linked_account_id === account.id)) {
        return fail(409, "passkey_exists", "This school account already has a passkey");
      }
      if (existing.length >= MAX_SCHOOL_PASSKEYS_PER_USER) {
        return fail(409, "passkey_limit", "Too many passkeys");
      }
      const webauthnUserId = newWebAuthnUserId();
      const name = `${shortText(account.display_name, 48) || "Gradey"} · Gradey`;
      const options = await passkeyRegistrationOptions(rp, {
        webauthnUserId,
        userName: name,
        userDisplayName: name,
        exclude: existing.map(credentialOf),
      });
      const challengeId = await ctx.store.insertChallenge({
        user_id: ctx.userId,
        challenge: options.challenge,
        purpose: "register",
        linked_account_id: account.id,
        webauthn_user_id: webauthnUserId,
        expires_at: new Date(ctx.now.getTime() + PASSKEY_CHALLENGE_TTL_MS).toISOString(),
      });
      return ok({ challengeId, options });
    }

    case "register-verify": {
      const tokensOnly = requireTokensOnlyClient(ctx);
      if (tokensOnly) return tokensOnly;
      const challenge = await ctx.store.consumeChallenge(
        stringValue(body.challengeId),
        ctx.userId,
        "register",
        nowIso,
      );
      if (!challenge || !challenge.linked_account_id || !challenge.webauthn_user_id) {
        return fail(410, "passkey_challenge_expired", "The passkey request expired. Try again.");
      }
      const account = await schoolAccount(ctx, challenge.linked_account_id);
      if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
      const payload = restorePayload(body.tokenPayload, account);
      if (!payload) return fail(422, "invalid_school_tokens", "The school sign-in could not be prepared");
      const verified = await verifyPasskeyRegistration(rp, {
        response: body.response,
        expectedChallenge: challenge.challenge,
      });
      if (!verified) return fail(400, "passkey_invalid", "The passkey could not be verified");
      const inserted = await ctx.store.insertPasskey({
        user_id: ctx.userId,
        linked_account_id: account.id,
        credential_id: verified.credentialId,
        public_key: verified.publicKey,
        sign_count: verified.counter,
        transports: verified.transports,
        webauthn_user_id: challenge.webauthn_user_id,
        device_type: verified.deviceType,
        backed_up: verified.backedUp,
      });
      if (inserted === "exists") {
        return fail(409, "passkey_exists", "This school account already has a passkey");
      }
      const armed = await ctx.store.arm(inserted.id, ctx.userId, payload);
      return ok({ passkey: summary({ ...inserted, secret_id: armed ? "armed" : null }, account) });
    }

    case "rearm": {
      const tokensOnly = requireTokensOnlyClient(ctx);
      if (tokensOnly) return tokensOnly;
      const row = (await ctx.store.listPasskeys(ctx.userId))
        .find((passkey) => passkey.id === stringValue(body.passkeyId));
      if (!row) return fail(404, "passkey_unknown", "This passkey no longer exists");
      if (row.secret_id) return ok({ armed: false, reason: "already_ready" });
      const account = await schoolAccount(ctx, row.linked_account_id);
      if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
      const payload = restorePayload(body.tokenPayload, account);
      if (!payload) return fail(422, "invalid_school_tokens", "The school sign-in could not be prepared");
      const armed = await ctx.store.arm(row.id, ctx.userId, payload);
      return ok(armed ? { armed: true } : { armed: false, reason: "already_ready" });
    }

    case "restore-options": {
      const ready = (await ctx.store.listPasskeys(ctx.userId)).filter((row) => row.secret_id);
      if (ready.length === 0) {
        return fail(404, "no_ready_passkey", "No passkey is ready for this Gradey ID");
      }
      const options = await passkeyLoginOptions(rp, ready.map(credentialOf));
      const challengeId = await ctx.store.insertChallenge({
        user_id: ctx.userId,
        challenge: options.challenge,
        purpose: "restore",
        linked_account_id: null,
        webauthn_user_id: null,
        expires_at: new Date(ctx.now.getTime() + PASSKEY_CHALLENGE_TTL_MS).toISOString(),
      });
      return ok({ challengeId, options });
    }

    case "restore-verify": {
      const challenge = await ctx.store.consumeChallenge(
        stringValue(body.challengeId),
        ctx.userId,
        "restore",
        nowIso,
      );
      if (!challenge) return fail(410, "passkey_challenge_expired", "The passkey request expired. Try again.");
      const credentialId = credentialIdOf(body.response);
      if (!credentialId) return fail(400, "passkey_invalid", "The passkey could not be verified");
      // Only this Gradey ID's passkeys count: a passkey alone opens nothing.
      const row = (await ctx.store.listPasskeys(ctx.userId))
        .find((passkey) => passkey.credential_id === credentialId);
      if (!row) return fail(404, "passkey_unknown", "This passkey is not set up for this Gradey ID");
      const handle = userHandleOf(body.response);
      const verified = handle && handle !== row.webauthn_user_id ? null : await verifyPasskeyLogin(rp, {
        response: body.response,
        expectedChallenge: challenge.challenge,
        credential: credentialOf(row),
      });
      if (!verified) return fail(401, "passkey_invalid", "The passkey could not be verified");
      await ctx.store.recordUse(row.id, verified.newCounter, verified.backedUp, nowIso);

      const taken = await ctx.store.take(row.id, ctx.userId);
      if (taken === "busy") {
        return fail(409, "passkey_busy", "The school sign-in is being refreshed. Try again in a moment.");
      }
      if (!taken) {
        return fail(409, "passkey_not_ready", "Open Gradey on a device where you signed in with your password first");
      }
      const account = await schoolAccount(ctx, row.linked_account_id);
      if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
      return ok({
        passkeyId: row.id,
        school: {
          provider: "bakalari",
          baseURL: stringValue(taken.baseURL),
          accessToken: stringValue(taken.accessToken),
          refreshToken: stringValue(taken.refreshToken),
          tokenType: stringValue(taken.tokenType) || "Bearer",
          expiresAt: stringValue(taken.expiresAt),
        },
        linkedAccount: toLinkedAccount(account),
        baseURL: account.base_url,
      });
    }

    case "delete": {
      const removed = await ctx.store.deletePasskey(stringValue(body.passkeyId), ctx.userId);
      return ok({ deleted: removed != null, credentialId: removed?.credential_id ?? null });
    }

    default:
      return fail(404, "unknown_action", "Unknown action");
  }
}

/** The app must say it never uploads passwords, as link-school-account requires. */
function requireTokensOnlyClient(ctx: SchoolPasskeyContext): SchoolPasskeyResult | null {
  if (ctx.headers.get(TOKENS_ONLY_HEADER) !== TOKENS_ONLY_VALUE) {
    return fail(426, "update_required", "Update Gradey to use passkeys");
  }
  return null;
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
  // Polling and web markers never travel with a restore family.
  delete payload.pollingSessionEstablishedAt;
  delete payload.webSessionEstablishedAt;
  return hasDedicatedBakalariRestoreSession(payload) ? payload : null;
}

async function schoolAccount(ctx: SchoolPasskeyContext, id: string) {
  if (!id) return null;
  return (await ctx.store.linkedAccounts(ctx.userId)).find((account) => account.id === id) ?? null;
}

async function summaries(ctx: SchoolPasskeyContext) {
  const [rows, accounts] = await Promise.all([
    ctx.store.listPasskeys(ctx.userId),
    ctx.store.linkedAccounts(ctx.userId),
  ]);
  return rows.map((row) => summary(row, accounts.find((account) => account.id === row.linked_account_id)));
}

function summary(row: SchoolPasskeyRow, account?: LinkedAccountRow) {
  return {
    id: row.id,
    linkedAccountId: row.linked_account_id,
    displayName: account?.display_name ?? null,
    schoolName: account?.school_name ?? null,
    ready: row.secret_id != null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function credentialOf(row: SchoolPasskeyRow): StoredPasskeyCredential {
  return {
    id: row.credential_id,
    publicKey: row.public_key,
    counter: Number(row.sign_count ?? 0),
    transports: Array.isArray(row.transports) ? row.transports.map(String) : [],
  };
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function shortText(value: unknown, max: number) {
  return stringValue(value).replace(/\s+/g, " ").slice(0, max);
}
