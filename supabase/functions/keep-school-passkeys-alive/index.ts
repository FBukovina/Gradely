// Hourly cron: refreshes token families parked for passkey sign-in once a day,
// so they still work when a new device shows up weeks later.
import { requestBakalariTokens } from "../_shared/bakalari-token-request.ts";
import { adminClient, providerSecretKey } from "../_shared/client.ts";
import { errorResponse, handleOptions, json, secretsMatch } from "../_shared/http.ts";
import { keepSchoolPasskeysAlive } from "../_shared/school-passkeys-keepalive.ts";
import { supabaseKeepAliveStore } from "../_shared/school-passkeys-store.ts";

const REQUEST_BUDGET_MS = 30_000;
const BATCH_BUDGET_MS = 60_000;

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  try {
    const expected = Deno.env.get("CRON_SECRET");
    if (!expected) throw new Error("Missing CRON_SECRET");
    if (!secretsMatch(req.headers.get("x-cron-secret"), expected)) {
      return json({ error: "Invalid cron secret" }, 401);
    }
    const outcome = await keepSchoolPasskeysAlive({
      store: supabaseKeepAliveStore(adminClient(), providerSecretKey()),
      now: new Date(),
      deadlineMs: Date.now() + BATCH_BUDGET_MS,
      refresh: (baseURL, refreshToken) =>
        requestBakalariTokens(
          baseURL,
          { grant_type: "refresh_token", refresh_token: refreshToken },
          AbortSignal.timeout(REQUEST_BUDGET_MS),
        ),
    });
    return json(outcome);
  } catch (error) {
    return errorResponse(error, "Could not keep passkey sign-ins alive");
  }
});
