// Gradey app on a new device: one passkey signs in to Gradey ID and, when a
// school sign-in is waiting, to the school as well. No Gradey ID session yet,
// so the passkey alone identifies the person. Only passkeys made in the app,
// of people on the rollout list (SCHOOL_PASSKEY_USER_IDS), get a session.
import type { GradeyPasskeyStore, PasskeyChallengeStore } from "./gradey-passkeys.ts";
import type { PasskeyAlert } from "./passkey-alerts.ts";
import { stringValue, verifyPasskeyAssertion } from "./gradey-passkeys.ts";
import { type SchoolPasskeyResult, takeSchoolSignIn } from "./school-passkeys.ts";
import { PASSKEY_CHALLENGE_TTL_MS, type PasskeyRelyingParty, passkeyLoginOptions } from "./webauthn.ts";

/** Login challenges one client (an IPv4 address or an IPv6 /64) may start per minute. */
export const MAX_LOGIN_CHALLENGES_PER_CLIENT_PER_MINUTE = 10;
/**
 * Login challenges across everyone per minute, well above real use. Past it a
 * known client under its own limit still gets in (anyone could push the total
 * up with enough addresses); the server logs it, and only callers the edge
 * gave no address for wait.
 */
export const MAX_LOGIN_CHALLENGES_PER_MINUTE = 600;

export interface PasskeySignInContext {
  store: GradeyPasskeyStore;
  challenges: PasskeyChallengeStore;
  rp: PasskeyRelyingParty | null;
  allowedFor(userId: string): boolean;
  /** A Gradey ID session for the person, in GoTrue's token response shape; null when none can be made. */
  mintSession(userId: string): Promise<Record<string, unknown> | null>;
  requestRearm(userId: string): Promise<void>;
  /** Tells the person's iPhones and iPads that a new device signed in. */
  notify(userId: string, alert: PasskeyAlert): Promise<void>;
  /** Hash of the caller's IP (its /64 for IPv6), for the per-client rate limit; null when unknown. */
  clientHash: string | null;
  now: Date;
}

const ok = (body: Record<string, unknown>): SchoolPasskeyResult => ({ status: 200, body });
const fail = (status: number, code: string, error: string): SchoolPasskeyResult => ({
  status,
  body: { error, code },
});

export async function handlePasskeySignIn(
  ctx: PasskeySignInContext,
  action: string,
  body: Record<string, unknown>,
): Promise<SchoolPasskeyResult> {
  const rp = ctx.rp;
  if (!rp) return fail(503, "passkeys_unavailable", "Passkeys are not set up on this server");
  const nowIso = ctx.now.toISOString();

  switch (action) {
    case "options": {
      if (ctx.challenges.countLoginChallengesSince) {
        const since = new Date(ctx.now.getTime() - 60_000).toISOString();
        if (
          ctx.clientHash &&
          await ctx.challenges.countLoginChallengesSince(since, ctx.clientHash) >=
            MAX_LOGIN_CHALLENGES_PER_CLIENT_PER_MINUTE
        ) {
          return fail(429, "rate_limited", "Too many attempts. Try again shortly.");
        }
        const overall = await ctx.challenges.countLoginChallengesSince(since);
        if (overall >= MAX_LOGIN_CHALLENGES_PER_MINUTE) {
          if (!ctx.clientHash) return fail(429, "rate_limited", "Too many attempts. Try again shortly.");
          if ((overall - MAX_LOGIN_CHALLENGES_PER_MINUTE) % 100 === 0) {
            console.warn(JSON.stringify({ event: "passkey_sign_in_challenges_high", perMinute: overall }));
          }
        }
      }
      // No allowCredentials: the passkey manager offers the Gradey passkey it holds.
      const options = await passkeyLoginOptions(rp);
      const challengeId = await ctx.challenges.insertChallenge({
        user_id: null,
        challenge: options.challenge,
        purpose: "login",
        linked_account_id: null,
        webauthn_user_id: null,
        client_hash: ctx.clientHash,
        expires_at: new Date(ctx.now.getTime() + PASSKEY_CHALLENGE_TTL_MS).toISOString(),
      });
      return ok({ challengeId, options });
    }

    case "verify": {
      const challenge = await ctx.challenges.consumeChallenge(
        stringValue(body.challengeId),
        null,
        "login",
        nowIso,
      );
      if (!challenge) return fail(410, "passkey_challenge_expired", "The passkey request expired. Try again.");
      const assertion = await verifyPasskeyAssertion(rp, ctx.store, {
        response: body.response,
        expectedChallenge: challenge.challenge,
        nowIso,
      });
      if (!assertion.ok) {
        return assertion.code === "passkey_unknown"
          ? {
            status: 404,
            body: {
              error: "This passkey no longer signs in to Gradey",
              code: "passkey_unknown",
              credentialId: assertion.credentialId,
            },
          }
          : fail(assertion.status, "passkey_invalid", "The passkey could not be verified");
      }
      const userId = assertion.passkey.user_id;
      if (!ctx.allowedFor(userId)) {
        return fail(403, "passkeys_unavailable", "Passkey sign-in isn't available for this account yet");
      }
      // A passkey added from a Gradey for Web session proves only that browser
      // session, which a QR link can hand to someone else. It never makes a
      // Gradey ID session; only passkeys made in the signed-in app do.
      if (assertion.passkey.created_from !== "app") {
        return fail(
          403,
          "passkey_web_only",
          "This passkey was added in Gradey for Web. Sign in with Apple, then create a passkey in the Gradey app.",
        );
      }
      const session = await ctx.mintSession(userId);
      if (!session) {
        return fail(409, "gradey_sign_in_unavailable", "Sign in with Apple, then use your passkey for the school");
      }
      const handover = await takeSchoolSignIn(ctx, userId);
      // A new device holds a Gradey ID session now: the person hears about it.
      await ctx.notify(userId, { event: "device_sign_in" });
      const schoolStatus = "error" in handover
        ? String(handover.error.body.code ?? "passkey_not_ready")
        : "handed_over";
      console.log(JSON.stringify({ event: "passkey_sign_in", via: "app", schoolStatus }));
      if ("error" in handover) {
        // Signed in to Gradey ID all the same; the app asks for the school next.
        return ok({ session, schoolStatus });
      }
      return ok({ session, schoolStatus, ...handover.body });
    }

    default:
      return fail(404, "unknown_action", "Unknown action");
  }
}
