// Gradey app side of passkeys. Every action needs a Gradey ID session; see
// _shared/gradey-passkeys.ts and _shared/school-passkeys.ts for the flow.
import { providerSecretKey, requireUser } from "../_shared/client.ts";
import { corsHeaders, errorResponse, handleOptions, json } from "../_shared/http.ts";
import { handleSchoolPasskeyAction, schoolPasskeysAllowedFor } from "../_shared/school-passkeys.ts";
import {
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
    const { supabase, user } = await requireUser(req);
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json({ error: "Request too large" }, 413);
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text || "{}");
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const result = await handleSchoolPasskeyAction(
      {
        store: supabaseGradeyPasskeyStore(supabase, providerSecretKey()),
        challenges: supabasePasskeyChallengeStore(supabase),
        requestRearm: requestSchoolSignInRearm,
        notify: requestPasskeyAlert,
        rp: passkeyRelyingPartyFromEnv((name) => Deno.env.get(name)),
        userId: user.id,
        allowed: schoolPasskeysAllowedFor(Deno.env.get("SCHOOL_PASSKEY_USER_IDS"), user.id),
        now: new Date(),
        headers: req.headers,
      },
      typeof body.action === "string" ? body.action : "",
      body,
    );
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (!(error instanceof Response)) console.error("school-passkeys failed", error);
    return errorResponse(error, "Could not handle the passkey request");
  }
});
