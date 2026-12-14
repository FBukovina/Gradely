import { clubLevelCount, receivesClubPush } from "./club-delivery.ts";
import {
  clubDebugAllowed,
  clubErrorCode,
  clubErrorStatus,
  clubGiftCode,
  clubPushPayload,
  clubPushPreference,
  defaultInviteBaseURL,
  inviteBaseURL,
  isClubSendingHour,
  toClubStatus,
} from "./club.ts";

Deno.test("club errors come from club: messages only", () => {
  assertEquals(clubErrorCode({ message: "club:too_late", code: "P0001" }), "too_late");
  assertEquals(clubErrorCode({ message: "club:school_already_used" }), "school_already_used");
  assertEquals(clubErrorCode({ message: "club:something_new" }), null);
  assertEquals(clubErrorCode({ message: "club:not_member" }), "not_member");
  assertEquals(clubErrorCode({ message: "club:drop_closed" }), "drop_closed");
  assertEquals(clubErrorCode({ message: "duplicate key value" }), null);
  assertEquals(clubErrorCode(new Error("club:own_code")), "own_code");
  assertEquals(clubErrorCode(null), null);
  assertEquals(clubErrorStatus("invalid_code"), 409);
  assertEquals(clubErrorStatus("no_profile"), 500);
});

Deno.test("invite base URL falls back and always ends with a slash", () => {
  assertEquals(inviteBaseURL(undefined), defaultInviteBaseURL);
  assertEquals(inviteBaseURL("  "), defaultInviteBaseURL);
  assertEquals(inviteBaseURL("https://club.gradey.app/i"), "https://club.gradey.app/i/");
});

Deno.test("club status maps the SQL shape for the app", () => {
  const status = toClubStatus({
    code: "K7MPQ2",
    qualified_invites: 2,
    pending_invites: "1",
    invites: [
      { status: "pending", joined_at: "2026-12-01T10:00:00Z", rewards_at: "2026-12-08T10:00:00Z" },
      { status: "qualified", joined_at: "2026-11-01T10:00:00Z", rewards_at: "2026-11-08T10:00:00Z" },
      { status: "unknown" },
      "junk",
    ],
    joined_via_invite: null,
    can_redeem: true,
    redeem_until: "2026-12-10T08:00:00Z",
    member: { number: 42, since: "2026-11-08T10:00:00Z", founding: true },
    drops: [
      { id: "frost", starts_at: "2026-12-31T23:00:00Z", ends_at: "2027-01-31T23:00:00Z", claimed_at: "2027-01-02T10:00:00Z" },
      { id: "hearts", starts_at: "2027-01-31T23:00:00Z", ends_at: "2027-02-28T23:00:00Z", claimed_at: null },
      { id: 7 },
    ],
    notifications: { friends: false, drops: true },
    founding_open: true,
    founding_until: null,
    server_time: "2027-01-05T09:00:00Z",
  }, defaultInviteBaseURL);

  assertEquals(status, {
    code: "K7MPQ2",
    inviteURL: "https://gradey-9628e.web.app/i/K7MPQ2",
    qualifiedInvites: 2,
    pendingInvites: 1,
    invites: [
      { status: "pending", joinedAt: "2026-12-01T10:00:00Z", rewardsAt: "2026-12-08T10:00:00Z" },
      { status: "qualified", joinedAt: "2026-11-01T10:00:00Z", rewardsAt: "2026-11-08T10:00:00Z" },
    ],
    joinedViaInvite: null,
    canRedeem: true,
    redeemUntil: "2026-12-10T08:00:00Z",
    member: { number: 42, since: "2026-11-08T10:00:00Z", founding: true },
    drops: [
      { id: "frost", startsAt: "2026-12-31T23:00:00Z", endsAt: "2027-01-31T23:00:00Z", claimedAt: "2027-01-02T10:00:00Z" },
      { id: "hearts", startsAt: "2027-01-31T23:00:00Z", endsAt: "2027-02-28T23:00:00Z", claimedAt: null },
    ],
    notifications: { friends: false, drops: true },
    foundingOpen: true,
    foundingUntil: null,
    serverTime: "2027-01-05T09:00:00Z",
  });
});

Deno.test("club status survives a missing or odd row", () => {
  assertEquals(toClubStatus(null, defaultInviteBaseURL), {
    code: "",
    inviteURL: defaultInviteBaseURL,
    qualifiedInvites: 0,
    pendingInvites: 0,
    invites: [],
    joinedViaInvite: null,
    canRedeem: false,
    redeemUntil: null,
    member: null,
    drops: [],
    notifications: { friends: true, drops: false },
    foundingOpen: false,
    foundingUntil: null,
    serverTime: null,
  });
  const joined = toClubStatus({
    code: "ABCDEF",
    qualified_invites: -3,
    joined_via_invite: { status: "qualified", joined_at: "a", rewards_at: "b" },
  }, defaultInviteBaseURL);
  assertEquals(joined.qualifiedInvites, 0);
  assertEquals(joined.joinedViaInvite, { status: "qualified", joinedAt: "a", rewardsAt: "b" });
});

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }`,
    );
  }
}

Deno.test("club debug is only for the configured Gradey IDs", () => {
  const me = "7B1C2D3E-0000-4000-8000-000000000001";
  assertEquals(clubDebugAllowed(me, undefined), false);
  assertEquals(clubDebugAllowed(me, ""), false);
  assertEquals(clubDebugAllowed(me, "someone-else"), false);
  assertEquals(clubDebugAllowed(me, me.toLowerCase()), true);
  assertEquals(clubDebugAllowed(me, `other, ${me}`), true);
  assertEquals(clubDebugAllowed(me, `other\n ${me}  `), true);
  assertEquals(clubDebugAllowed("", "anything"), false);
  assertEquals(clubDebugAllowed(me, "7B1C2D3E"), false);
});

Deno.test("club pushes use the app's own strings and open Club", () => {
  const row = { id: "n1", user_id: "u", kind: "level", level: 2, drop_id: null };
  assertEquals(clubPushPayload(row), {
    aps: {
      alert: { "title-loc-key": "club.push.level2.title", "loc-key": "club.push.level2.body" },
      sound: "default",
      "thread-id": "gradey-club",
    },
    url: "gradey://club",
  });
  const keys = (kind: string, level: number | null = null) => {
    const payload = clubPushPayload({ id: "n", user_id: "u", kind, level, drop_id: null });
    return payload ? [payload.aps.alert["title-loc-key"], payload.aps.alert["loc-key"]] : null;
  };
  assertEquals(keys("level", 9), ["club.push.friendJoined.title", "club.push.friendJoined.top"]);
  assertEquals(keys("level", null), ["club.push.level1.title", "club.push.level1.body"]);
  assertEquals(keys("invite_redeemed"), ["club.push.inviteRedeemed.title", "club.push.inviteRedeemed.body"]);
  assertEquals(keys("friend_joined", 2), ["club.push.friendJoined.title", "club.push.friendJoined.body"]);
  assertEquals(keys("friend_joined", 3), ["club.push.friendJoined.title", "club.push.friendJoined.top"]);
  assertEquals(keys("drop"), ["club.push.drop.title", "club.push.drop.body"]);
  assertEquals(keys("something_else"), null);
  assertEquals(clubPushPreference("drop"), "drops");
  assertEquals(clubPushPreference("level"), "friends");
});

Deno.test("club pushes wait for daytime in Prague", () => {
  // 7:59 and 21:00 in winter (UTC+1) are outside, 8:00 and 20:59 inside.
  assertEquals(isClubSendingHour(new Date("2027-01-05T06:59:00Z")), false);
  assertEquals(isClubSendingHour(new Date("2027-01-05T07:00:00Z")), true);
  assertEquals(isClubSendingHour(new Date("2027-01-05T19:59:00Z")), true);
  assertEquals(isClubSendingHour(new Date("2027-01-05T20:00:00Z")), false);
  // Summer time (UTC+2).
  assertEquals(isClubSendingHour(new Date("2027-06-05T06:30:00Z")), true);
  assertEquals(isClubSendingHour(new Date("2027-06-05T19:30:00Z")), false);
});

Deno.test("Club beta pushes only reach eligible installations on the same account", () => {
  const store = { environment: "production" };
  const beta = { ...store, supports_club: true };
  const reverted = { ...store, supports_club: false };
  const debug = { environment: "sandbox" };
  assertEquals(receivesClubPush(beta, false, false), true);
  assertEquals(receivesClubPush(store, false, false), false);
  assertEquals(receivesClubPush(store, false, true), false);
  assertEquals(receivesClubPush(reverted, false, true), false);
  assertEquals(receivesClubPush(debug, false, true), true);
  assertEquals(receivesClubPush(debug, false, false), false);
  assertEquals(receivesClubPush(store, true, false), true);
});

Deno.test("extended Club levels use per-device keys and survive a downgrade", () => {
  assertEquals(clubLevelCount(true, 6), 6);
  assertEquals(clubLevelCount(false, 6), 3);
  assertEquals(clubLevelCount(true, undefined), 3);
  assertEquals(clubLevelCount(true, 100), 3);
  for (const level of [4, 5, 6]) {
    const row = { id: "n", user_id: "u", kind: "level", level, drop_id: null };
    assertEquals(clubPushPayload(row, 6)?.aps.alert, {
      "title-loc-key": "club.push.level" + level + ".title",
      "loc-key": "club.push.level" + level + ".body",
    });
    assertEquals(clubPushPayload(row, 3)?.aps.alert["loc-key"], "club.push.friendJoined.top");
  }
  for (const level of [3, 4, 5, 6]) {
    const row = { id: "n", user_id: "u", kind: "friend_joined", level, drop_id: null };
    assertEquals(clubPushPayload(row, 6)?.aps.alert["loc-key"],
      level === 6 ? "club.push.friendJoined.top" : "club.push.friendJoined.body");
  }
});

Deno.test("FIFTY pushes only use keys supported by this installation", () => {
  const row = { id: "n", user_id: "u", kind: "level", level: 7, drop_id: null };
  assertEquals(clubLevelCount(true, 7), 7);
  assertEquals(clubLevelCount(false, 7), 3);
  assertEquals(clubPushPayload(row, 7)?.aps.alert, {
    "title-loc-key": "club.push.level7.title",
    "loc-key": "club.push.level7.body",
  });
  for (const count of [3, 6] as const) {
    assertEquals(clubPushPayload(row, count)?.aps.alert["loc-key"], "club.push.friendJoined.top");
  }
  const friend = { ...row, kind: "friend_joined" };
  assertEquals(clubPushPayload({ ...friend, level: 6 }, 7)?.aps.alert["loc-key"], "club.push.friendJoined.body");
  assertEquals(clubPushPayload(friend, 7)?.aps.alert["loc-key"], "club.push.friendJoined.top");
});

Deno.test("FIFTY gifts are distinct from invite codes and absent from status", () => {
  const code = "G50-1234567890ABCDEF1234567890ABCDEF";
  assertEquals(clubGiftCode(" " + code.toLowerCase() + "\n"), code);
  for (const bad of [null, 50, {}, "K7MPQ2", code.slice(1), code + "0", code.replace("A", "Z")]) {
    assertEquals(clubGiftCode(bad), null);
  }
  for (const error of ["invalid_gift", "gift_used", "gift_locked"] as const) {
    assertEquals(clubErrorCode({ message: "club:" + error }), error);
    assertEquals(clubErrorStatus(error), 409);
  }
  const status = toClubStatus({ qualified_invites: 50, gift_code: code }, defaultInviteBaseURL);
  assertEquals(JSON.stringify(status).includes(code), false);
});
