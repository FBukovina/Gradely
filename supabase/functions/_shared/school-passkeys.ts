// Gradey app side of passkeys (needs a Gradey ID session). See
// gradey-passkeys.ts for the model: one passkey per person, plus a waiting
// school sign-in that a device with the password parks here. School passwords
// never reach this code: any body that carries a password field is refused.
import { toLinkedAccount } from "./account-settings.ts";
import { containsProviderPassword } from "./provider-secret.ts";
import {
  credentialOf,
  type GradeyPasskeyStore,
  type LinkedAccountRow,
  MAX_PASSKEYS_PER_USER,
  type PasskeyChallengeStore,
  passkeySummary,
  personalRegistrationOptions,
  restorePayload,
  schoolHandover,
  schoolPasskeysAllowedFor,
  stringValue,
  verifyPasskeyAssertion,
} from "./gradey-passkeys.ts";
import type { PasskeyAlert } from "./passkey-alerts.ts";
import {
  PASSKEY_CHALLENGE_TTL_MS,
  type PasskeyRelyingParty,
  passkeyLoginOptions,
  verifyPasskeyRegistration,
} from "./webauthn.ts";

export { restorePayload, schoolPasskeysAllowedFor };

/** The header every app build that never uploads passwords sends. */
export const TOKENS_ONLY_HEADER = "x-gradey-provider-session";
export const TOKENS_ONLY_VALUE = "tokens-only-v1";

export interface SchoolPasskeyContext {
  store: GradeyPasskeyStore;
  challenges: PasskeyChallengeStore;
  rp: PasskeyRelyingParty | null;
  userId: string;
  /** False while the user is not on the rollout list; see schoolPasskeysAllowedFor. */
  allowed: boolean;
  now: Date;
  headers: Headers;
  /** Asks the person's devices with the password to park a new family. */
  requestRearm(userId: string): Promise<void>;
  /** Tells the person's iPhones and iPads about a new passkey or a new device. */
  notify(userId: string, alert: PasskeyAlert): Promise<void>;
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
      ? ok({ available: false, passkeys: [], signIns: [] })
      : fail(503, "passkeys_unavailable", "Passkeys are not set up on this server");
  }
  const nowIso = ctx.now.toISOString();

  switch (action) {
    case "status": {
      await ctx.store.checkIn(ctx.userId, nowIso);
      return ok({ available: true, ...(await statusBody(ctx)) });
    }

    // A new passkey of the person. Optionally parks a school sign-in with it.
    case "register-options": {
      const accounts = await ctx.store.linkedAccounts(ctx.userId);
      const name = accounts.find((account) => account.provider === "bakalari")?.display_name ??
        accounts[0]?.display_name ?? "Gradey";
      const prepared = await personalRegistrationOptions(rp, ctx.store, ctx.userId, String(name));
      if (prepared.limit) return fail(409, "passkey_limit", "Too many passkeys");
      const challengeId = await ctx.challenges.insertChallenge({
        user_id: ctx.userId,
        challenge: prepared.options.challenge,
        purpose: "register",
        linked_account_id: null,
        webauthn_user_id: prepared.webauthnUserId,
        expires_at: new Date(ctx.now.getTime() + PASSKEY_CHALLENGE_TTL_MS).toISOString(),
      });
      return ok({ challengeId, options: prepared.options });
    }

    case "register-verify": {
      const tokensOnly = requireTokensOnlyClient(ctx);
      if (tokensOnly) return tokensOnly;
      const challenge = await ctx.challenges.consumeChallenge(
        stringValue(body.challengeId),
        ctx.userId,
        "register",
        nowIso,
      );
      if (!challenge || !challenge.webauthn_user_id) {
        return fail(410, "passkey_challenge_expired", "The passkey request expired. Try again.");
      }
      // Check the tokens before saving anything, so a bad request leaves no passkey behind.
      let parked: { account: LinkedAccountRow; payload: Record<string, unknown> } | null = null;
      if (body.tokenPayload != null) {
        const account = await schoolAccount(ctx, stringValue(body.linkedAccountId));
        if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
        const payload = restorePayload(body.tokenPayload, account);
        if (!payload) return fail(422, "invalid_school_tokens", "The school sign-in could not be prepared");
        parked = { account, payload };
      }
      const verified = await verifyPasskeyRegistration(rp, {
        response: body.response,
        expectedChallenge: challenge.challenge,
      });
      if (!verified) return fail(400, "passkey_invalid", "The passkey could not be verified");
      const inserted = await ctx.store.insertPasskey({
        user_id: ctx.userId,
        credential_id: verified.credentialId,
        public_key: verified.publicKey,
        sign_count: verified.counter,
        transports: verified.transports,
        webauthn_user_id: challenge.webauthn_user_id,
        device_type: verified.deviceType,
        backed_up: verified.backedUp,
        created_from: "app",
        web_session_id: null,
      });
      if (inserted === "exists") return fail(409, "passkey_exists", "This passkey is already saved");
      await ctx.notify(ctx.userId, { event: "passkey_added" });
      const armed = parked ? await ctx.store.arm(ctx.userId, parked.account.id, parked.payload) : false;
      return ok({ passkey: passkeySummary(inserted), armed, ...(await statusBody(ctx)) });
    }

    // Parks a school sign-in. Needs no Face ID: Gradey ID plus the school
    // password on this device (it made the tokens) are enough, and only the
    // person's passkeys can take it. "rearm" is the 2.11 (1) dev build's name.
    case "arm":
    case "rearm": {
      const tokensOnly = requireTokensOnlyClient(ctx);
      if (tokensOnly) return tokensOnly;
      if ((await ctx.store.listPasskeys(ctx.userId)).length === 0) {
        return fail(409, "no_passkey", "Make a passkey first");
      }
      const account = await schoolAccount(ctx, stringValue(body.linkedAccountId));
      if (!account) return fail(404, "school_account_unknown", "This school account is not linked to Gradey ID");
      const payload = restorePayload(body.tokenPayload, account);
      if (!payload) return fail(422, "invalid_school_tokens", "The school sign-in could not be prepared");
      const armed = await ctx.store.arm(ctx.userId, account.id, payload);
      return ok(armed ? { armed: true } : { armed: false, reason: "already_ready" });
    }

    case "restore-options": {
      const passkeys = await ctx.store.listPasskeys(ctx.userId);
      const ready = (await ctx.store.listSlots(ctx.userId)).some((slot) => slot.secret_id);
      if (passkeys.length === 0 || !ready) {
        return fail(404, "no_ready_passkey", "No passkey is ready for this Gradey ID");
      }
      const options = await passkeyLoginOptions(rp, passkeys.map(credentialOf));
      const challengeId = await ctx.challenges.insertChallenge({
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
      const challenge = await ctx.challenges.consumeChallenge(
        stringValue(body.challengeId),
        ctx.userId,
        "restore",
        nowIso,
      );
      if (!challenge) return fail(410, "passkey_challenge_expired", "The passkey request expired. Try again.");
      // Only this Gradey ID's passkeys count.
      const assertion = await verifyPasskeyAssertion(rp, ctx.store, {
        response: body.response,
        expectedChallenge: challenge.challenge,
        userId: ctx.userId,
        nowIso,
      });
      if (!assertion.ok) {
        return assertion.code === "passkey_unknown"
          ? fail(404, "passkey_unknown", "This passkey is not set up for this Gradey ID")
          : fail(assertion.status, "passkey_invalid", "The passkey could not be verified");
      }
      const handover = await takeSchoolSignIn(ctx, ctx.userId);
      if ("error" in handover) return handover.error;
      // The school sign-in went to a new device: the person hears about it.
      await ctx.notify(ctx.userId, { event: "device_sign_in" });
      console.log(JSON.stringify({ event: "passkey_sign_in", via: "app_school_step" }));
      return ok({ passkeyId: assertion.passkey.id, ...handover.body });
    }

    case "delete": {
      const removed = await ctx.store.deletePasskey(stringValue(body.passkeyId), ctx.userId);
      if (removed && (await ctx.store.listPasskeys(ctx.userId)).length === 0) {
        // Nothing guards a parked family any more.
        await ctx.store.dropSlots(ctx.userId);
      }
      return ok({ deleted: removed != null, credentialId: removed?.credential_id ?? null });
    }

    default:
      return fail(404, "unknown_action", "Unknown action");
  }
}

/** Takes the person's waiting school sign-in for the app and asks for a new one. */
export async function takeSchoolSignIn(
  ctx: { store: GradeyPasskeyStore; requestRearm(userId: string): Promise<void> },
  userId: string,
): Promise<{ body: Record<string, unknown> } | { error: SchoolPasskeyResult }> {
  const taken = await ctx.store.take(userId);
  if (taken === "busy") {
    return { error: fail(409, "passkey_busy", "The school sign-in is being refreshed. Try again in a moment.") };
  }
  await ctx.requestRearm(userId);
  if (!taken) {
    return {
      error: fail(409, "passkey_not_ready", "Open Gradey on a device where you signed in with your password first"),
    };
  }
  const account = (await ctx.store.linkedAccounts(userId)).find((row) => row.id === taken.linkedAccountId);
  if (!account) return { error: fail(404, "school_account_unknown", "This school account is not linked to Gradey ID") };
  return {
    body: {
      school: schoolHandover(taken.payload),
      linkedAccount: toLinkedAccount(account),
      baseURL: account.base_url,
    },
  };
}

/** The app must say it never uploads passwords, as link-school-account requires. */
function requireTokensOnlyClient(ctx: SchoolPasskeyContext): SchoolPasskeyResult | null {
  if (ctx.headers.get(TOKENS_ONLY_HEADER) !== TOKENS_ONLY_VALUE) {
    return fail(426, "update_required", "Update Gradey to use passkeys");
  }
  return null;
}

async function schoolAccount(ctx: SchoolPasskeyContext, id: string) {
  if (!id) return null;
  return (await ctx.store.linkedAccounts(ctx.userId)).find((account) => account.id === id) ?? null;
}

async function statusBody(ctx: SchoolPasskeyContext) {
  const [passkeys, slots, accounts] = await Promise.all([
    ctx.store.listPasskeys(ctx.userId),
    ctx.store.listSlots(ctx.userId),
    ctx.store.linkedAccounts(ctx.userId),
  ]);
  return {
    maxPasskeys: MAX_PASSKEYS_PER_USER,
    passkeys: passkeys.map((row) => passkeySummary(row)),
    signIns: accounts
      .filter((account) => account.provider === "bakalari")
      .map((account) => {
        const slot = slots.find((row) => row.linked_account_id === account.id);
        return {
          linkedAccountId: account.id,
          displayName: account.display_name ?? null,
          schoolName: account.school_name ?? null,
          ready: slot?.secret_id != null,
          lastUsedAt: slot?.last_used_at ?? null,
        };
      }),
  };
}
