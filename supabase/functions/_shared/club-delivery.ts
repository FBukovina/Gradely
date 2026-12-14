// TestFlight uses production APNs, so its environment alone cannot distinguish
// a beta phone from a store installation belonging to the very same account.
export function receivesClubPush(
  device: { environment: string; supports_club?: boolean },
  launched: boolean,
  debug: boolean,
) {
  return launched || device.supports_club === true || (debug && device.environment === "sandbox");
}
