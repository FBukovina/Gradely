import { hkdfSync } from "node:crypto";
import { resolve } from "node:path";
import { reviewConfig } from "./connector/review.ts";
import { parseGeminiRedirectUris } from "./connector/tokens.ts";
import {
  createGradeyWebApp,
  createSupabaseMobileVerifier,
} from "./app.ts";
import {
  SqliteWebDeviceStore,
  SupabaseEdgeWebDeviceStore,
  SupabaseWebDeviceStore,
  type WebDeviceStore,
} from "./store.ts";

/**
 * Builds the production Gradey for Web app from environment variables.
 * Shared by the long-running Node server (`index.ts`) and the Vercel
 * function (`vercel.ts`), so both enforce the same configuration.
 */
export function createProductionApp(env: NodeJS.ProcessEnv = process.env) {
  // Vercel sets VERCEL=1; its functions are always served over HTTPS.
  const isProduction = env.NODE_ENV === "production" || env.VERCEL === "1";
  const port = Number(env.PORT ?? env.GRADEY_WEB_API_PORT ?? "8787");
  const providerSecretKey = env.PROVIDER_SECRET_KEY ?? "";
  const gatewaySecret = env.WEB_BFF_GATEWAY_SECRET ?? "";
  // Without its own secret, the CSRF key is derived, never reused: the gateway
  // secret and the provider key guard school tokens and must not double as key
  // material for values sent to browsers.
  const csrfSecret =
    env.GRADEY_WEB_CSRF_SECRET ?? deriveCsrfSecret(gatewaySecret || providerSecretKey);
  const supabaseUrl = env.SUPABASE_URL ?? "";
  const supabaseAnonKey = env.SUPABASE_ANON_KEY ?? "";
  const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY ?? "";

  if (!csrfSecret || csrfSecret.length < 32) {
    throw new Error(
      "GRADEY_WEB_CSRF_SECRET, WEB_BFF_GATEWAY_SECRET, or PROVIDER_SECRET_KEY (>= 32 characters) is required.",
    );
  }

  if (!supabaseUrl || (!supabaseAnonKey && !supabaseServiceRoleKey)) {
    throw new Error(
      "SUPABASE_URL and SUPABASE_ANON_KEY (or SUPABASE_SERVICE_ROLE_KEY) are required to verify mobile Gradey ID sessions.",
    );
  }

  const allowedOrigins = parseOrigins(env.GRADEY_WEB_ALLOWED_ORIGINS);

  let store: WebDeviceStore;
  let storeMode: string;

  if (supabaseUrl && supabaseAnonKey && gatewaySecret.length >= 32) {
    store = new SupabaseEdgeWebDeviceStore(supabaseUrl, supabaseAnonKey, gatewaySecret);
    storeMode = "supabase-edge-gateway";
  } else if (supabaseServiceRoleKey && providerSecretKey.length >= 32) {
    store = new SupabaseWebDeviceStore(supabaseUrl, supabaseServiceRoleKey, providerSecretKey);
    storeMode = "supabase-postgres";
  } else if (providerSecretKey.length >= 32) {
    store = new SqliteWebDeviceStore(
      env.GRADEY_WEB_SQLITE_PATH ?? resolve(process.cwd(), ".gradey-data/web-sessions.sqlite"),
      providerSecretKey,
      // The Supabase gateway reads its passkey origins from its own secrets.
      { passkeyOrigins: [env.GRADEY_WEB_PUBLIC_ORIGIN ?? "", ...allowedOrigins].filter(Boolean) },
    );
    storeMode = "sqlite";
  } else {
    throw new Error(
      "Configure WEB_BFF_GATEWAY_SECRET (recommended; keeps PROVIDER_SECRET_KEY inside Supabase) or PROVIDER_SECRET_KEY (>= 32 characters).",
    );
  }

  const app = createGradeyWebApp({
    store,
    csrfSecret,
    verifyMobileToken: createSupabaseMobileVerifier(
      supabaseUrl,
      supabaseAnonKey || supabaseServiceRoleKey,
    ),
    allowedOrigins,
    supabaseUrl,
    appleWebServicesId: env.APPLE_WEB_SERVICES_ID ?? "",
    forceSecureCookies: isProduction ? true : undefined,
    connector: {
      review: reviewConfig(env.GRADEY_MCP_REVIEW_HASH, supabaseUrl, gatewaySecret),
      publicOrigin: env.GRADEY_WEB_PUBLIC_ORIGIN || undefined,
      otherOrigins: parseOrigins(env.GRADEY_CONNECTOR_OTHER_ORIGINS),
      // Keep the private rollout list intact so turning off public enrolment restores it.
      allowedUserIds: env.GRADEY_CONNECTOR_PUBLIC === "true"
        ? "all"
        : parseConnectorUsers(env.GRADEY_CONNECTOR_USER_IDS),
      geminiProjects: parseGeminiRedirectUris(env.GRADEY_GEMINI_REDIRECT_URIS),
    },
  });

  return { app, port, storeMode };
}

function parseOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function deriveCsrfSecret(rootSecret: string): string {
  if (!rootSecret) return "";
  return Buffer.from(
    hkdfSync("sha256", rootSecret, "", "gradey-web-csrf-v1", 32),
  ).toString("base64url");
}

/** "*" lets every Gradey account connect an assistant; otherwise a comma list of user ids. */
function parseConnectorUsers(value: string | undefined): string[] | "all" {
  const trimmed = (value ?? "").trim();
  if (trimmed === "*") return "all";
  return trimmed
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter((id) => /^[0-9a-f-]{36}$/.test(id));
}
