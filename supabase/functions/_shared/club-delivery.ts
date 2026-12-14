// TestFlight uses production APNs, so its environment alone cannot distinguish
// a beta phone from a store installation belonging to the very same account.
export function receivesClubPush(
  device: { environment: string; supports_club?: boolean },
  launched: boolean,
  debug: boolean,
) {
  return launched || device.supports_club === true || (debug && device.environment === "sandbox");
}

export type ClubLevelCount = 3 | 6 | 7;

// Never use a client-supplied number as a localization key or membership.
export function clubLevelCount(supportsClub: boolean, reported: unknown): ClubLevelCount {
  if (!supportsClub) return 3;
  return reported === 6 || reported === 7 ? reported : 3;
}
