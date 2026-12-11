/**
 * Sending one alert through APNs with the token-based (.p8) key.
 *
 * The same steps as in `send-apns`, which keeps its own copy so the mark
 * pipeline doesn't change when this does. Needs APNS_TEAM_ID, APNS_KEY_ID,
 * APNS_PRIVATE_KEY_P8 and APNS_TOPIC.
 */

let cachedJWT: { value: string; expiresAt: number } | null = null;

export async function sendAPNSAlert(options: {
  token: string;
  environment: string;
  payload: unknown;
  apnsID: string;
  collapseID: string;
}) {
  const topic = Deno.env.get("APNS_TOPIC");
  if (!topic) throw new Error("Missing APNS_TOPIC");
  const jwt = await apnsJWT();
  const host = options.environment === "production"
    ? "https://api.push.apple.com"
    : "https://api.sandbox.push.apple.com";
  return await fetch(`${host}/3/device/${options.token}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${jwt}`,
      "apns-topic": topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-id": options.apnsID,
      "apns-collapse-id": options.collapseID.slice(0, 64),
      "content-type": "application/json",
    },
    body: JSON.stringify(options.payload),
    signal: AbortSignal.timeout(15_000),
  });
}

export async function apnsReason(response: Response) {
  try {
    const body = await response.json();
    return typeof body?.reason === "string" ? body.reason : null;
  } catch {
    return null;
  }
}

async function apnsJWT() {
  if (cachedJWT && cachedJWT.expiresAt > Date.now()) {
    return cachedJWT.value;
  }

  const teamID = Deno.env.get("APNS_TEAM_ID");
  const keyID = Deno.env.get("APNS_KEY_ID");
  const privateKey = Deno.env.get("APNS_PRIVATE_KEY_P8");
  if (!teamID || !keyID || !privateKey) {
    throw new Error("Missing APNs credentials");
  }

  const header = base64URL(JSON.stringify({ alg: "ES256", kid: keyID }));
  const claims = base64URL(
    JSON.stringify({ iss: teamID, iat: Math.floor(Date.now() / 1000) }),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  const value = `${header}.${claims}.${base64URL(new Uint8Array(signature))}`;
  cachedJWT = { value, expiresAt: Date.now() + 50 * 60 * 1000 };
  return value;
}

function pemToArrayBuffer(pem: string) {
  const base64 = pem.replace(
    /-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,
    "",
  );
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

function base64URL(value: string | Uint8Array) {
  const bytes = typeof value === "string"
    ? new TextEncoder().encode(value)
    : value;
  const binary = String.fromCharCode(...bytes);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/g,
    "",
  );
}
