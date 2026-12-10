// Keeps the token families parked for passkey sign-in alive. Nobody uses a
// parked family until a new device shows up, which can be weeks away, and a
// Bakaláři refresh token that sits unused for long enough stops working. So
// once a day each family is refreshed, the same way the poller refreshes its
// own. A family the school refuses is dropped; a device with the password
// parks a new one next time it runs.
import {
  type BakalariTokenResponse,
  isProviderAuthenticationError,
} from "./bakalari-provider-session.ts";
import { sanitizeProviderSecret } from "./provider-secret.ts";
import { requireSafeProviderURL } from "./provider-url.ts";

/** A parked family is refreshed once it is this old. */
export const RESTORE_REFRESH_AFTER_MS = 20 * 60 * 60 * 1000;
/** How long a refresh may hold its family before another run may try. */
export const RESTORE_LEASE_MS = 2 * 60 * 1000;
/**
 * A waiting school sign-in is dropped when no device of the person has opened
 * Gradey for this long: it shouldn't sit on the server for months unwatched.
 */
export const RESTORE_STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface LeasedRestoreFamily {
  slot_id: string;
  user_id: string;
  secret_id: string;
}

export interface KeepAliveStore {
  dropStale(checkedInBeforeIso: string): Promise<number>;
  lease(limit: number, refreshedBeforeIso: string, leaseUntilIso: string): Promise<LeasedRestoreFamily[]>;
  readSecret(secretId: string): Promise<Record<string, unknown> | null>;
  finish(slotId: string, secretId: string, payload: Record<string, unknown>): Promise<boolean>;
  disarm(slotId: string, secretId: string, reason: string): Promise<boolean>;
}

export interface KeepAliveOutcome {
  dropped: number;
  refreshed: number;
  rejected: number;
  failed: number;
}

export async function keepSchoolPasskeysAlive(deps: {
  store: KeepAliveStore;
  now: Date;
  refresh: (baseURL: string, refreshToken: string) => Promise<BakalariTokenResponse>;
  limit?: number;
  deadlineMs?: number;
}): Promise<KeepAliveOutcome> {
  const { store, now } = deps;
  const outcome: KeepAliveOutcome = { dropped: 0, refreshed: 0, rejected: 0, failed: 0 };
  outcome.dropped = await store.dropStale(new Date(now.getTime() - RESTORE_STALE_AFTER_MS).toISOString());

  const leased = await store.lease(
    deps.limit ?? 50,
    new Date(now.getTime() - RESTORE_REFRESH_AFTER_MS).toISOString(),
    new Date(now.getTime() + RESTORE_LEASE_MS).toISOString(),
  );
  for (const family of leased) {
    // Unfinished families keep their old refreshed_at and are picked up next hour.
    if (deps.deadlineMs != null && Date.now() >= deps.deadlineMs) break;
    try {
      const secret = await store.readSecret(family.secret_id);
      const refreshToken = typeof secret?.refreshToken === "string" ? secret.refreshToken : "";
      if (!secret || secret.provider !== "bakalari" || !refreshToken) {
        await store.disarm(family.slot_id, family.secret_id, "unusable");
        outcome.rejected += 1;
        continue;
      }
      const baseURL = requireSafeProviderURL(secret.baseURL, "Stored school URL");
      const tokens = await deps.refresh(baseURL, refreshToken);
      const refreshedAt = new Date();
      const payload = {
        ...sanitizeProviderSecret(secret),
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        tokenType: tokens.tokenType || "Bearer",
        expiresAt: new Date(refreshedAt.getTime() + tokens.expiresIn * 1000).toISOString(),
      };
      if (await store.finish(family.slot_id, family.secret_id, payload)) {
        outcome.refreshed += 1;
      } else {
        // Handed over or replaced meanwhile. The school now holds tokens newer
        // than the ones we would store, so there is nothing to keep.
        outcome.failed += 1;
      }
    } catch (error) {
      if (isProviderAuthenticationError(error)) {
        await store.disarm(family.slot_id, family.secret_id, "refresh_rejected");
        outcome.rejected += 1;
      } else {
        outcome.failed += 1;
      }
    }
  }
  return outcome;
}
