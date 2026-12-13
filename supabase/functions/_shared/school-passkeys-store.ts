// Postgres side of Gradey passkeys: gradey_passkeys, gradey_passkey_users,
// school_sign_in_slots and school_passkey_challenges, plus the atomic RPCs
// from the 20261210220000_gradey_passkeys migration.
import type { PasskeyAlert } from "./passkey-alerts.ts";
import type { adminClient } from "./client.ts";
import { clientAddressOf, rateLimitKeyOf } from "./client-address.ts";
import type {
  GradeyPasskeyRow,
  GradeyPasskeyStore,
  LinkedAccountRow,
  PasskeyChallengeRow,
  PasskeyChallengeStore,
  SchoolSignInSlotRow,
} from "./gradey-passkeys.ts";
import { newWebAuthnUserId, schoolPasskeysAllowedFor } from "./gradey-passkeys.ts";
import type { KeepAliveStore, LeasedRestoreFamily } from "./school-passkeys-keepalive.ts";

type Supabase = ReturnType<typeof adminClient>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function supabaseGradeyPasskeyStore(supabase: Supabase, secretKey: string): GradeyPasskeyStore {
  return {
    async listPasskeys(userId) {
      const { data, error } = await supabase
        .from("gradey_passkeys")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as GradeyPasskeyRow[];
    },

    async findPasskey(credentialId) {
      const { data, error } = await supabase
        .from("gradey_passkeys")
        .select("*")
        .eq("credential_id", credentialId)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as GradeyPasskeyRow | null;
    },

    async userHandle(userId) {
      const { error: insertErr } = await supabase
        .from("gradey_passkey_users")
        .upsert({ user_id: userId, webauthn_user_id: newWebAuthnUserId() }, {
          onConflict: "user_id",
          ignoreDuplicates: true,
        });
      if (insertErr) throw insertErr;
      const { data, error } = await supabase
        .from("gradey_passkey_users")
        .select("webauthn_user_id")
        .eq("user_id", userId)
        .single();
      if (error || !data) throw error ?? new Error("Missing passkey user handle");
      return String(data.webauthn_user_id);
    },

    async insertPasskey(passkey) {
      const { data, error } = await supabase
        .from("gradey_passkeys")
        .insert(passkey)
        .select("*")
        .single();
      if (error?.code === "23505") return "exists";
      if (error || !data) throw error ?? new Error("Failed to save the passkey");
      return data as GradeyPasskeyRow;
    },

    async recordUse(passkeyId, counter, backedUp, nowIso) {
      const { error } = await supabase
        .from("gradey_passkeys")
        .update({ sign_count: counter, backed_up: backedUp, last_used_at: nowIso })
        .eq("id", passkeyId);
      if (error) throw error;
    },

    async deletePasskey(passkeyId, userId) {
      if (!UUID_PATTERN.test(passkeyId)) return null;
      const { data, error } = await supabase
        .from("gradey_passkeys")
        .delete()
        .eq("id", passkeyId)
        .eq("user_id", userId)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as GradeyPasskeyRow | null;
    },

    async linkedAccounts(userId) {
      const { data, error } = await supabase
        .from("linked_accounts")
        .select("*")
        .eq("user_id", userId)
        .in("provider", ["bakalari", "eduPage"]);
      if (error) throw error;
      return (data ?? []) as LinkedAccountRow[];
    },

    async listSlots(userId) {
      const { data, error } = await supabase
        .from("school_sign_in_slots")
        .select("id,user_id,linked_account_id,secret_id,armed_at,disarm_reason,last_used_at")
        .eq("user_id", userId);
      if (error) throw error;
      return (data ?? []) as SchoolSignInSlotRow[];
    },

    async checkIn(userId, nowIso) {
      const { error } = await supabase
        .from("school_sign_in_slots")
        .update({ checked_in_at: nowIso })
        .eq("user_id", userId);
      if (error) throw error;
    },

    async arm(userId, linkedAccountId, payload) {
      const { data, error } = await supabase.rpc("arm_school_sign_in", {
        p_user_id: userId,
        p_linked_account_id: linkedAccountId,
        p_payload: payload,
        p_key: secretKey,
      });
      if (error) throw error;
      return data === true;
    },

    async take(userId) {
      const { data, error } = await supabase.rpc("take_school_sign_in", {
        p_user_id: userId,
        p_key: secretKey,
      });
      if (error?.message?.includes("school_sign_in_busy")) return "busy";
      if (error) throw error;
      if (!data || typeof data !== "object") return null;
      const record = data as Record<string, unknown>;
      const payload = record.payload;
      if (typeof record.linkedAccountId !== "string" || !payload || typeof payload !== "object") return null;
      return { linkedAccountId: record.linkedAccountId, payload: payload as Record<string, unknown> };
    },

    async dropSlots(userId) {
      const { error } = await supabase
        .from("school_sign_in_slots")
        .delete()
        .eq("user_id", userId);
      if (error) throw error;
    },
  };
}

export function supabasePasskeyChallengeStore(supabase: Supabase): PasskeyChallengeStore {
  return {
    async insertChallenge(row) {
      // Old challenges are useless; clearing them here keeps the table small.
      await supabase
        .from("school_passkey_challenges")
        .delete()
        .lt("expires_at", new Date(Date.now() - 60_000).toISOString());
      const { data, error } = await supabase
        .from("school_passkey_challenges")
        .insert(row)
        .select("id")
        .single();
      if (error || !data) throw error ?? new Error("Failed to start the passkey request");
      return String(data.id);
    },

    async consumeChallenge(id, userId, purpose, nowIso) {
      if (!UUID_PATTERN.test(id)) return null;
      let query = supabase
        .from("school_passkey_challenges")
        .update({ used_at: nowIso })
        .eq("id", id)
        .eq("purpose", purpose)
        .is("used_at", null)
        .gt("expires_at", nowIso);
      query = userId == null ? query.is("user_id", null) : query.eq("user_id", userId);
      const { data, error } = await query.select("*").maybeSingle();
      if (error) throw error;
      return (data ?? null) as PasskeyChallengeRow | null;
    },

    async countLoginChallengesSince(sinceIso, clientHash) {
      let query = supabase
        .from("school_passkey_challenges")
        .select("id", { count: "exact", head: true })
        .eq("purpose", "login")
        .gte("created_at", sinceIso);
      if (clientHash) query = query.eq("client_hash", clientHash);
      const { count, error } = await query;
      if (error) throw error;
      return count ?? 0;
    },
  };
}

export function supabaseKeepAliveStore(supabase: Supabase, secretKey: string): KeepAliveStore {
  return {
    async dropStale(checkedInBeforeIso) {
      const { data, error } = await supabase
        .from("school_sign_in_slots")
        .update({ secret_id: null, armed_at: null, refreshed_at: null, lease_until: null, disarm_reason: "stale" })
        .not("secret_id", "is", null)
        .lt("checked_in_at", checkedInBeforeIso)
        .select("id");
      if (error) throw error;
      return data?.length ?? 0;
    },

    async lease(limit, refreshedBeforeIso, leaseUntilIso) {
      const { data, error } = await supabase.rpc("lease_school_sign_in_refreshes", {
        p_limit: limit,
        p_refreshed_before: refreshedBeforeIso,
        p_lease_until: leaseUntilIso,
      });
      if (error) throw error;
      return ((data ?? []) as LeasedRestoreFamily[]).map((family) => ({
        ...family,
        failed_refreshes: Number(family.failed_refreshes) || 0,
      }));
    },

    async readSecret(secretId) {
      const { data, error } = await supabase.rpc("read_provider_secret", {
        p_secret_id: secretId,
        p_key: secretKey,
      });
      if (error) throw error;
      return data && typeof data === "object" ? data as Record<string, unknown> : null;
    },

    async finish(slotId, secretId, payload) {
      const { data, error } = await supabase.rpc("finish_school_sign_in_refresh", {
        p_slot_id: slotId,
        p_secret_id: secretId,
        p_payload: payload,
        p_key: secretKey,
      });
      if (error) throw error;
      return data === true;
    },

    async postpone(slotId, secretId, retryAtIso) {
      const { data, error } = await supabase.rpc("postpone_school_sign_in_refresh", {
        p_slot_id: slotId,
        p_secret_id: secretId,
        p_retry_at: retryAtIso,
      });
      if (error) throw error;
      return data === true;
    },

    async disarm(slotId, secretId, reason) {
      const { data, error } = await supabase.rpc("disarm_school_sign_in", {
        p_slot_id: slotId,
        p_secret_id: secretId,
        p_reason: reason,
      });
      if (error) throw error;
      return data === true;
    },
  };
}

/**
 * Shows a security alert on the person's iPhones and iPads (a new browser or
 * device signed in with their passkey, or a passkey was added). Best effort:
 * a failed push never blocks the sign-in.
 */
export async function requestPasskeyAlert(userId: string, alert: PasskeyAlert): Promise<void> {
  // Rollout list only until the app build with the alert texts is out.
  if (!schoolPasskeysAllowedFor(Deno.env.get("SCHOOL_PASSKEY_USER_IDS"), userId)) return;
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) return;
  const send = (async () => {
    try {
      const response = await fetch(`${url}/functions/v1/send-apns`, {
        method: "POST",
        headers: { Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "passkey-alert", userId, alert }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) console.warn(JSON.stringify({ event: "passkey_alert_push_failed", status: response.status }));
    } catch (error) {
      console.warn(JSON.stringify({
        event: "passkey_alert_push_failed",
        reason: error instanceof Error ? error.message : "unknown",
      }));
    }
  })();
  // The sign-in doesn't wait for APNs: the edge runtime finishes the push
  // after the response is sent.
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?(promise: Promise<unknown>): void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(send);
    return;
  }
  await send;
}

/**
 * Keyed hash of the caller's IP (its /64 for IPv6), for per-client rate
 * limits: the address itself is never stored, and without the server's key
 * the hash can't be turned back into one. Null when the edge gave no address.
 */
export async function clientHashOf(req: Request): Promise<string | null> {
  const address = clientAddressOf(req.headers);
  const client = address ? rateLimitKeyOf(address) : null;
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!client || !secret) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`gradey-client-limit:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(client));
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Asks the person's iPhones and iPads to park a new school sign-in, with a
 * silent push. Best effort: the app also parks one whenever it opens.
 */
export async function requestSchoolSignInRearm(userId: string): Promise<void> {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) return;
  try {
    const response = await fetch(`${url}/functions/v1/send-apns`, {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceRoleKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "school-sign-in-rearm", userId }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) console.warn(JSON.stringify({ event: "school_sign_in_rearm_push_failed", status: response.status }));
  } catch (error) {
    console.warn(JSON.stringify({
      event: "school_sign_in_rearm_push_failed",
      reason: error instanceof Error ? error.message : "unknown",
    }));
  }
}

/**
 * A Gradey ID session for the person, made without any e-mail being sent: an
 * admin magic-link token, exchanged at once. Null when the account has no
 * e-mail or GoTrue refuses.
 */
export async function mintGradeySession(supabase: Supabase, userId: string): Promise<Record<string, unknown> | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const apiKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !apiKey) return null;
  const { data: userData, error: userErr } = await supabase.auth.admin.getUserById(userId);
  const email = userData?.user?.email;
  if (userErr || !email) return null;
  const { data: link, error: linkErr } = await supabase.auth.admin.generateLink({ type: "magiclink", email });
  const tokenHash = link?.properties?.hashed_token;
  if (linkErr || !tokenHash) {
    console.error(JSON.stringify({ event: "passkey_session_link_failed", reason: linkErr?.message ?? "no token" }));
    return null;
  }
  const response = await fetch(`${url}/auth/v1/verify`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "magiclink", token_hash: tokenHash }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    console.error(JSON.stringify({ event: "passkey_session_verify_failed", status: response.status }));
    return null;
  }
  const session = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (typeof session?.access_token !== "string" || typeof session?.refresh_token !== "string") return null;
  if ((session.user as Record<string, unknown> | undefined)?.id !== userId) return null;
  return session;
}
