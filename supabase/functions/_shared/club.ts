import type { ClubLevelCount } from "./club-delivery.ts";

/** Gradey Club referral helpers shared by the `club-referrals` function. */

export const clubErrorCodes = [
  "invalid_code",
  "own_code",
  "already_joined",
  "too_late",
  "school_not_linked",
  "school_already_used",
  "no_profile",
  "not_member",
  "drop_closed",
  "invalid_gift",
  "gift_used",
  "gift_locked",
] as const;

export type ClubErrorCode = typeof clubErrorCodes[number];

export function clubGiftCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const code = raw.trim().toUpperCase();
  return /^G50-[0-9A-F]{32}$/.test(code) ? code : null;
}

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
    member: toMember(status.member),
    drops: Array.isArray(status.drops)
      ? status.drops.map(toDrop).filter((value) => value != null)
      : [],
    notifications: toNotificationSettings(status.notifications),
    foundingOpen: status.founding_open === true,
    foundingUntil: stringOrNull(status.founding_until),
    serverTime: stringOrNull(status.server_time),
  };
}

function toMember(value: unknown) {
  const member = recordValue(value);
  if (!member) return null;
  const number = count(member.number);
  if (number < 1) return null;
  return {
    number,
    since: stringOrNull(member.since),
    founding: member.founding === true,
  };
}

function toDrop(value: unknown) {
  const drop = recordValue(value);
  if (!drop || typeof drop.id !== "string") return null;
  const startsAt = stringOrNull(drop.starts_at);
  const endsAt = stringOrNull(drop.ends_at);
  if (!startsAt || !endsAt) return null;
  return {
    id: drop.id,
    startsAt,
    endsAt,
    claimedAt: stringOrNull(drop.claimed_at),
  };
}

function toNotificationSettings(value: unknown) {
  const settings = recordValue(value) ?? {};
  return {
    friends: settings.friends !== false,
    drops: settings.drops === true,
  };
}

function stringOrNull(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** A row of `club_notifications` as the sender needs it. */
export interface ClubNotificationRow {
  id: string;
  user_id: string;
  kind: string;
  level: number | null;
  drop_id: string | null;
}

/**
 * The APNs payload for a Club notification. The text comes from the app's
 * own strings (`title-loc-key`, `loc-key`), so it's in the language the app
 * is set to. Tapping it opens Gradey Club. Null for a kind this build of the
 * sender doesn't know.
 */
export function clubPushPayload(notification: ClubNotificationRow, maxLevel: ClubLevelCount = 3) {
  const keys = clubPushKeys(notification, maxLevel);
  if (!keys) return null;
  return {
    aps: {
      alert: { "title-loc-key": keys.title, "loc-key": keys.body },
      sound: "default",
      "thread-id": "gradey-club",
    },
    url: "gradey://club",
  };
}

function clubPushKeys(notification: ClubNotificationRow, maxLevel: ClubLevelCount) {
  switch (notification.kind) {
    case "invite_redeemed":
      return { title: "club.push.inviteRedeemed.title", body: "club.push.inviteRedeemed.body" };
    case "level": {
      const level = Math.max(notification.level ?? 1, 1);
      // Older builds are already at their maximum. Do not replay the Gold
      // unlock or send keys missing from their string catalogs.
      if (level > maxLevel) {
        return { title: "club.push.friendJoined.title", body: "club.push.friendJoined.top" };
      }
      return { title: `club.push.level${level}.title`, body: `club.push.level${level}.body` };
    }
    case "friend_joined":
      return (notification.level ?? 0) >= maxLevel
        ? { title: "club.push.friendJoined.title", body: "club.push.friendJoined.top" }
        : { title: "club.push.friendJoined.title", body: "club.push.friendJoined.body" };
    case "drop":
      return { title: "club.push.drop.title", body: "club.push.drop.body" };
    default:
      return null;
  }
}

/** Which preference a kind of notification follows. */
export function clubPushPreference(kind: string): "friends" | "drops" {
  return kind === "drop" ? "drops" : "friends";
}

/**
 * Club notifications go out between 8:00 and 21:00 in Prague; the rest
 * wait for the next run in that window.
 */
export function isClubSendingHour(now: Date) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Prague",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );
  return hour >= 8 && hour < 21;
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
