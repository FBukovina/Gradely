// Gradey app on a new device: sign in to Gradey ID (and the school, when a
// sign-in is waiting) with a passkey alone. No Gradey ID session yet, so this
// function runs without JWT verification; the passkey signature is the proof.
// See _shared/passkey-sign-in.ts.
import { adminClient, providerSecretKey } from "../_shared/client.ts";
import { schoolPasskeysAllowedFor } from "../_shared/gradey-passkeys.ts";
import { corsHeaders, errorResponse, handleOptions, json } from "../_shared/http.ts";
import { handlePasskeySignIn } from "../_shared/passkey-sign-in.ts";
import {
  clientHashOf,
  mintGradeySession,
  requestPasskeyAlert,
  requestSchoolSignInRearm,
  supabaseGradeyPasskeyStore,
  supabasePasskeyChallengeStore,
} from "../_shared/school-passkeys-store.ts";
import { passkeyRelyingPartyFromEnv } from "../_shared/webauthn.ts";

const MAX_BODY_BYTES = 64 * 1024;

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json({ error: "Request too large" }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text || "{}");
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const supabase = adminClient();
    const result = await handlePasskeySignIn(
      {
        store: supabaseGradeyPasskeyStore(supabase, providerSecretKey()),
        challenges: supabasePasskeyChallengeStore(supabase),
        rp: passkeyRelyingPartyFromEnv((name) => Deno.env.get(name)),
        allowedFor: (userId) => schoolPasskeysAllowedFor(Deno.env.get("SCHOOL_PASSKEY_USER_IDS"), userId),
        mintSession: (userId) => mintGradeySession(supabase, userId),
        requestRearm: requestSchoolSignInRearm,
        notify: requestPasskeyAlert,
        clientHash: await clientHashOf(req),
        now: new Date(),
      },
      typeof body.action === "string" ? body.action : "",
      body,
    );
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (!(error instanceof Response)) console.error("passkey-sign-in failed", error);
    return errorResponse(error, "Could not handle the passkey sign-in");
  }
});
