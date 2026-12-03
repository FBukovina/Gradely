/** Gradey Club referral helpers shared by the `club-referrals` function. */

export const clubErrorCodes = [
  "invalid_code",
  "own_code",
  "already_joined",
  "too_late",
  "school_not_linked",
  "school_already_used",
  "no_profile",
] as const;

export type ClubErrorCode = typeof clubErrorCodes[number];

/** Where invite links point until the Club page gets a custom domain. */
export const defaultInviteBaseURL = "https://gradey-9628e.web.app/i/";

type UnknownRecord = Record<string, unknown>;

/**
 * The `club:` error a SQL function raised, or null for any other error.
 * PostgREST passes `raise exception 'club:…'` through as the message.
 */
export function clubErrorCode(error: unknown): ClubErrorCode | null {
  const message = error != null && typeof error === "object"
    ? (error as UnknownRecord).message
    : null;
  if (typeof message !== "string" || !message.startsWith("club:")) return null;
  const code = message.slice("club:".length);
  return (clubErrorCodes as readonly string[]).includes(code)
    ? code as ClubErrorCode
    : null;
}

/** HTTP status for a Club error: a missing profile is the server's problem. */
export function clubErrorStatus(code: ClubErrorCode) {
  return code === "no_profile" ? 500 : 409;
}

/**
 * Whether this Gradey ID may use Club debug in the app. The allowed accounts
 * are a server secret (`CLUB_DEBUG_ACCOUNT_IDS`, comma or space separated),
 * so the list can't be changed from an app build.
 */
export function clubDebugAllowed(userID: string, configured: string | undefined) {
  if (!userID || !configured) return false;
  const wanted = userID.trim().toLowerCase();
  return configured
    .split(/[\s,]+/)
    .some((id) => id.trim().toLowerCase() === wanted);
}

export function inviteBaseURL(configured: string | undefined) {
  const trimmed = configured?.trim();
  if (!trimmed) return defaultInviteBaseURL;
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** The app's view of `club_status()`, with the invite link added. */
export function toClubStatus(row: unknown, baseURL: string) {
  const status = recordValue(row) ?? {};
  const code = typeof status.code === "string" ? status.code : "";
  return {
    code,
    inviteURL: `${baseURL}${encodeURIComponent(code)}`,
    qualifiedInvites: count(status.qualified_invites),
    pendingInvites: count(status.pending_invites),
    invites: Array.isArray(status.invites)
      ? status.invites.map(toReferral).filter((value) => value != null)
      : [],
    joinedViaInvite: toReferral(status.joined_via_invite),
    canRedeem: status.can_redeem === true,
    redeemUntil: typeof status.redeem_until === "string"
      ? status.redeem_until
      : null,
  };
}

function toReferral(value: unknown) {
  const referral = recordValue(value);
  if (!referral) return null;
  const state = referral.status;
  if (state !== "pending" && state !== "qualified" && state !== "void") {
    return null;
  }
  return {
    status: state,
    joinedAt: String(referral.joined_at ?? ""),
    rewardsAt: String(referral.rewards_at ?? ""),
  };
}

function count(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function recordValue(value: unknown): UnknownRecord | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : null;
}
