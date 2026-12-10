// Postgres side of school passkeys: tables school_passkeys and
// school_passkey_challenges, plus the atomic RPCs from the
// 20261210180000_school_passkeys migration.
import type { adminClient } from "./client.ts";
import type { KeepAliveStore, LeasedRestoreFamily } from "./school-passkeys-keepalive.ts";
import type {
  LinkedAccountRow,
  SchoolPasskeyChallengeRow,
  SchoolPasskeyRow,
  SchoolPasskeyStore,
} from "./school-passkeys.ts";

type Supabase = ReturnType<typeof adminClient>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function supabaseSchoolPasskeyStore(supabase: Supabase, secretKey: string): SchoolPasskeyStore {
  return {
    async listPasskeys(userId) {
      const { data, error } = await supabase
        .from("school_passkeys")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as SchoolPasskeyRow[];
    },

    async checkIn(userId, nowIso) {
      const { error } = await supabase
        .from("school_passkeys")
        .update({ checked_in_at: nowIso })
        .eq("user_id", userId);
      if (error) throw error;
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
      const { data, error } = await supabase
        .from("school_passkey_challenges")
        .update({ used_at: nowIso })
        .eq("id", id)
        .eq("user_id", userId)
        .eq("purpose", purpose)
        .is("used_at", null)
        .gt("expires_at", nowIso)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as SchoolPasskeyChallengeRow | null;
    },

    async insertPasskey(passkey) {
      const { data, error } = await supabase
        .from("school_passkeys")
        .insert(passkey)
        .select("*")
        .single();
      if (error?.code === "23505") return "exists";
      if (error || !data) throw error ?? new Error("Failed to save the passkey");
      return data as SchoolPasskeyRow;
    },

    async recordUse(passkeyId, counter, backedUp, nowIso) {
      const { error } = await supabase
        .from("school_passkeys")
        .update({ sign_count: counter, backed_up: backedUp, last_used_at: nowIso, checked_in_at: nowIso })
        .eq("id", passkeyId);
      if (error) throw error;
    },

    async arm(passkeyId, userId, payload) {
      const { data, error } = await supabase.rpc("arm_school_passkey", {
        p_passkey_id: passkeyId,
        p_user_id: userId,
        p_payload: payload,
        p_key: secretKey,
      });
      if (error) throw error;
      return data === true;
    },

    async take(passkeyId, userId) {
      const { data, error } = await supabase.rpc("take_school_passkey_secret", {
        p_passkey_id: passkeyId,
        p_user_id: userId,
        p_key: secretKey,
      });
      if (error?.message?.includes("school_passkey_busy")) return "busy";
      if (error) throw error;
      return data && typeof data === "object" ? data as Record<string, unknown> : null;
    },

    async deletePasskey(passkeyId, userId) {
      if (!UUID_PATTERN.test(passkeyId)) return null;
      const { data, error } = await supabase
        .from("school_passkeys")
        .delete()
        .eq("id", passkeyId)
        .eq("user_id", userId)
        .select("*")
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as SchoolPasskeyRow | null;
    },
  };
}

export function supabaseKeepAliveStore(supabase: Supabase, secretKey: string): KeepAliveStore {
  return {
    async dropStale(checkedInBeforeIso) {
      const { data, error } = await supabase
        .from("school_passkeys")
        .update({ secret_id: null, armed_at: null, refreshed_at: null, lease_until: null, disarm_reason: "stale" })
        .not("secret_id", "is", null)
        .lt("checked_in_at", checkedInBeforeIso)
        .select("id");
      if (error) throw error;
      return data?.length ?? 0;
    },

    async lease(limit, refreshedBeforeIso, leaseUntilIso) {
      const { data, error } = await supabase.rpc("lease_school_passkey_refreshes", {
        p_limit: limit,
        p_refreshed_before: refreshedBeforeIso,
        p_lease_until: leaseUntilIso,
      });
      if (error) throw error;
      return (data ?? []) as LeasedRestoreFamily[];
    },

    async readSecret(secretId) {
      const { data, error } = await supabase.rpc("read_provider_secret", {
        p_secret_id: secretId,
        p_key: secretKey,
      });
      if (error) throw error;
      return data && typeof data === "object" ? data as Record<string, unknown> : null;
    },

    async finish(passkeyId, secretId, payload) {
      const { data, error } = await supabase.rpc("finish_school_passkey_refresh", {
        p_passkey_id: passkeyId,
        p_secret_id: secretId,
        p_payload: payload,
        p_key: secretKey,
      });
      if (error) throw error;
      return data === true;
    },

    async disarm(passkeyId, secretId, reason) {
      const { data, error } = await supabase.rpc("disarm_school_passkey", {
        p_passkey_id: passkeyId,
        p_secret_id: secretId,
        p_reason: reason,
      });
      if (error) throw error;
      return data === true;
    },
  };
}
