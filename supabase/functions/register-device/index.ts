import { clubLevelCount } from "../_shared/club-delivery.ts";
import { errorResponse, handleOptions, json } from "../_shared/http.ts";
import {
  adminClient,
  providerSecretKey,
  requireUser,
} from "../_shared/client.ts";

// APNs device tokens are hex and go into the APNs request path. FCM
// registration tokens are URL-safe base64 with a colon. Nothing else may pass.
const APNS_TOKEN_PATTERN = /^[0-9a-f]{64,200}$/i;
const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/;
const TOKEN_PATTERNS: Record<string, RegExp> = {
  ios: APNS_TOKEN_PATTERN,
  macos: APNS_TOKEN_PATTERN,
  android: FCM_TOKEN_PATTERN,
};
function isPushToken(token: string, platform?: string) {
  if (token.length > 4096) return false;
  const patterns = platform === undefined
    ? Object.values(TOKEN_PATTERNS)
    : [TOKEN_PATTERNS[platform]].filter(Boolean);
  return patterns.some((pattern) => pattern.test(token));
}
const ENVIRONMENTS = new Set(["sandbox", "production"]);

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    if (req.method !== "POST" && req.method !== "DELETE") {
      return json({ error: "Method not allowed" }, 405);
    }
    const body = await req.json().catch(() => null);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!isPushToken(token)) {
      return json({ error: "Invalid push token" }, 422);
    }
    const tokenHash = await sha256(token);

    // Signing out: this device must stop receiving the account's marks. The raw
    // push token is known only to the device, so holding it is enough; no Gradey
    // ID session is needed. That lets the app finish an offline sign-out later.
    if (req.method === "DELETE") {
      const supabase = adminClient();
      const { data: registration, error } = await supabase
        .from("device_push_tokens")
        .select("id,token_secret_id")
        .eq("token_hash", tokenHash)
        .maybeSingle();
      if (error) throw error;
      if (registration) {
        await deleteRegistration(supabase, registration);
      }
      return json({});
    }

    const { supabase, user } = await requireUser(req);
    const { data: existing, error: existingError } = await supabase
      .from("device_push_tokens")
      .select("id,user_id,token_secret_id")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (existingError) throw existingError;

    if (
      !Object.hasOwn(TOKEN_PATTERNS, body.platform) ||
      !ENVIRONMENTS.has(body.environment)
    ) {
      return json({ error: "Invalid platform or environment" }, 422);
    }
    if (!isPushToken(token, body.platform)) {
      return json({ error: "Invalid push token" }, 422);
    }

    // A device capability, not a Club membership or debug grant. Clear on downgrade.
    const supportsClub = body.platform === "ios" && body.supportsClub === true;
    if (existing && existing.user_id === user.id) {
      // Same device, same account: keep the stored token, refresh the row.
      const { error } = await supabase
        .from("device_push_tokens")
        .update({
          platform: body.platform,
          environment: body.environment,
          supports_club: supportsClub,
          club_level_count: clubLevelCount(supportsClub, body.clubLevelCount),
          last_seen_at: new Date().toISOString(),
          invalidated_at: null,
        })
        .eq("id", existing.id)
        .eq("user_id", user.id);
      if (error) throw error;
      return json({});
    }

    // A token belongs to one physical device. If another account registered it
    // earlier (shared iPad, signed out offline), that registration is stale:
    // remove it so the previous account's marks stop arriving here.
    if (existing) {
      await deleteRegistration(supabase, existing);
    }

    const { data: tokenSecretID, error: secretError } = await supabase.rpc(
      "store_provider_secret",
      {
        p_user_id: user.id,
        p_payload: { token },
        p_key: providerSecretKey(),
      },
    );
    if (secretError) throw secretError;

    const { error } = await supabase
      .from("device_push_tokens")
      .insert({
        user_id: user.id,
        platform: body.platform,
        environment: body.environment,
        supports_club: supportsClub,
        club_level_count: clubLevelCount(supportsClub, body.clubLevelCount),
        token_hash: tokenHash,
        token_secret_id: tokenSecretID,
        last_seen_at: new Date().toISOString(),
        invalidated_at: null,
      });
    if (error) {
      await supabase.from("encrypted_provider_secrets").delete().eq(
        "id",
        tokenSecretID,
      ).eq("user_id", user.id);
      throw error;
    }

    return json({});
  } catch (error) {
    return errorResponse(error, "Could not register device");
  }
});

async function deleteRegistration(
  supabase: ReturnType<typeof adminClient>,
  registration: { id: string; token_secret_id: string },
) {
  const { error } = await supabase.from("device_push_tokens").delete().eq(
    "id",
    registration.id,
  );
  if (error) throw error;
  // The encrypted copy of the token goes with it.
  const { error: secretError } = await supabase
    .from("encrypted_provider_secrets")
    .delete()
    .eq("id", registration.token_secret_id);
  if (secretError) throw secretError;
}

async function sha256(value: string) {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}
