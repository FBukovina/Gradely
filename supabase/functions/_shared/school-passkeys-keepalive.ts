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
/** How long one school may take to answer a refresh. */
export const RESTORE_REQUEST_TIMEOUT_MS = 10_000;
/** How many schools are asked at once, so a few slow ones can't hold up the rest. */
export const RESTORE_CONCURRENCY = 5;
/**
 * A family whose school failed to answer (not a refusal) waits this long
 * before the next try, doubling with every further failure in a row.
 */
export const RESTORE_RETRY_AFTER_MS = 60 * 60 * 1000;
/** After this many failures in a row the family is dropped. */
export const RESTORE_MAX_FAILED_REFRESHES = 6;

export interface LeasedRestoreFamily {
  slot_id: string;
  user_id: string;
  secret_id: string;
  /** Failed refreshes in a row since the family was parked or last refreshed. */
  failed_refreshes: number;
}

export interface KeepAliveStore {
  dropStale(checkedInBeforeIso: string): Promise<number>;
  lease(limit: number, refreshedBeforeIso: string, leaseUntilIso: string): Promise<LeasedRestoreFamily[]>;
  readSecret(secretId: string): Promise<Record<string, unknown> | null>;
  finish(slotId: string, secretId: string, payload: Record<string, unknown>): Promise<boolean>;
  /** Counts a failed refresh and leaves the family alone until `retryAtIso`. */
  postpone(slotId: string, secretId: string, retryAtIso: string): Promise<boolean>;
  disarm(slotId: string, secretId: string, reason: string): Promise<boolean>;
}

export interface KeepAliveOutcome {
  dropped: number;
  refreshed: number;
  rejected: number;
  failed: number;
}

/** When a family that has now failed `failures` times in a row is tried again. */
export function restoreRetryAt(now: Date, failures: number): Date {
  const exponent = Math.max(0, Math.min(failures - 1, 16));
  return new Date(now.getTime() + RESTORE_RETRY_AFTER_MS * 2 ** exponent);
}

class RefreshTimeoutError extends Error {
  constructor() {
    super("school_refresh_timeout");
  }
}

async function withTimeout<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new RefreshTimeoutError());
      reject(new RefreshTimeoutError());
    }, timeoutMs);
  });
  try {
    // The race also covers a refresh that ignores the signal.
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function keepSchoolPasskeysAlive(deps: {
  store: KeepAliveStore;
  now: Date;
  refresh: (baseURL: string, refreshToken: string, signal: AbortSignal) => Promise<BakalariTokenResponse>;
  limit?: number;
  deadlineMs?: number;
  requestTimeoutMs?: number;
  concurrency?: number;
}): Promise<KeepAliveOutcome> {
  const { store, now } = deps;
  const requestTimeoutMs = deps.requestTimeoutMs ?? RESTORE_REQUEST_TIMEOUT_MS;
  const outcome: KeepAliveOutcome = { dropped: 0, refreshed: 0, rejected: 0, failed: 0 };
  outcome.dropped = await store.dropStale(new Date(now.getTime() - RESTORE_STALE_AFTER_MS).toISOString());

  const leased = await store.lease(
    deps.limit ?? 50,
    new Date(now.getTime() - RESTORE_REFRESH_AFTER_MS).toISOString(),
    new Date(now.getTime() + RESTORE_LEASE_MS).toISOString(),
  );

  // A school that doesn't answer is not a refusal, but it mustn't stay at the
  // front of the queue either: the family waits longer after every failure
  // and is dropped after too many.
  async function recordFailure(family: LeasedRestoreFamily) {
    const failures = (family.failed_refreshes ?? 0) + 1;
    try {
      if (failures >= RESTORE_MAX_FAILED_REFRESHES) {
        await store.disarm(family.slot_id, family.secret_id, "refresh_failing");
      } else {
        await store.postpone(family.slot_id, family.secret_id, restoreRetryAt(now, failures).toISOString());
      }
    } catch {
      // The lease runs out on its own; the next run tries again.
    }
  }

  async function refreshFamily(family: LeasedRestoreFamily) {
    try {
      const secret = await store.readSecret(family.secret_id);
      const refreshToken = typeof secret?.refreshToken === "string" ? secret.refreshToken : "";
      if (!secret || secret.provider !== "bakalari" || !refreshToken) {
        await store.disarm(family.slot_id, family.secret_id, "unusable");
        outcome.rejected += 1;
        return;
      }
      const baseURL = requireSafeProviderURL(secret.baseURL, "Stored school URL");
      const tokens = await withTimeout(requestTimeoutMs, (signal) => deps.refresh(baseURL, refreshToken, signal));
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
        await store.disarm(family.slot_id, family.secret_id, "refresh_rejected").catch(() => false);
        outcome.rejected += 1;
      } else {
        await recordFailure(family);
        outcome.failed += 1;
      }
    }
  }

  const queue = [...leased];
  const worker = async () => {
    for (let family = queue.shift(); family; family = queue.shift()) {
      // Families not started in time keep their lease until it runs out and
      // are picked up by the next run.
      if (deps.deadlineMs != null && Date.now() >= deps.deadlineMs) return;
      await refreshFamily(family);
    }
  };
  const workers = Math.max(1, Math.min(deps.concurrency ?? RESTORE_CONCURRENCY, queue.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return outcome;
}
