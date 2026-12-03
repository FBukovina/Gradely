import {
  clubDebugAllowed,
  clubErrorCode,
  clubErrorStatus,
  defaultInviteBaseURL,
  inviteBaseURL,
  toClubStatus,
} from "./club.ts";

Deno.test("club errors come from club: messages only", () => {
  assertEquals(clubErrorCode({ message: "club:too_late", code: "P0001" }), "too_late");
  assertEquals(clubErrorCode({ message: "club:school_already_used" }), "school_already_used");
  assertEquals(clubErrorCode({ message: "club:something_new" }), null);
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
