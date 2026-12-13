// Asks a Bakaláři school for new tokens. The same request the poller makes;
// kept here so other functions don't have to touch the poller.
import {
  type BakalariTokenResponse,
  parseBakalariTokenResponse,
  ProviderAuthenticationError,
} from "./bakalari-provider-session.ts";
import { readLimitedText } from "./provider-response.ts";
import { providerFetch } from "./provider-url.ts";

const BAKALARI_ACCEPT_LANGUAGE = "cs-CZ";

export async function requestBakalariTokens(
  baseURL: string,
  fields: Record<string, string>,
  signal: AbortSignal,
  fetchImpl: typeof fetch = providerFetch,
): Promise<BakalariTokenResponse> {
  const body = new URLSearchParams({ client_id: "ANDR", ...fields });
  const response = await fetchImpl(new URL("api/login", baseURL).toString(), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Accept-Language": BAKALARI_ACCEPT_LANGUAGE,
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
    },
    body,
    redirect: "error",
    signal,
  });
  if (response.status === 400 || response.status === 401) {
    throw new ProviderAuthenticationError("bakalari_refresh_rejected");
  }
  if (!response.ok) throw new Error(`bakalari_token_status_${response.status}`);
  return parseBakalariTokenResponse(JSON.parse(await readLimitedText(response, 64 * 1024)));
}
