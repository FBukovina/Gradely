import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

// Everything an AI connector (ChatGPT, Claude, ...) holds is sealed by this
// server: the client id it registered, the authorization request while the
// user scans the QR code, the authorization code, and the access and refresh
// tokens. The web session the phone approved is the only state: it is the
// refresh token family, it holds the jti of the one refresh token that may be
// used next, and revoking it in Linked devices ends the connector.

export const CONNECTOR_SCOPE = "school:read";
export const AUTHORIZATION_REQUEST_TTL_MS = 15 * 60 * 1000;
export const AUTHORIZATION_CODE_TTL_MS = 2 * 60 * 1000;
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
/** Same as the web session's idle lifetime; every refresh starts it again. */
export const REFRESH_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * A refresh token that stays the same can't restart its own clock, so it gets
 * the web session's 30-day maximum. The session still ends it sooner, after
 * 14 idle days or when the user removes the connection.
 */
export const FIXED_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Connector sessions present this instead of a browser's user agent. */
export const CONNECTOR_USER_AGENT_FAMILY = "connector:desktop";

// A sealed value carries the client id, so it needs room for the longest one.
const MAX_SEALED_LENGTH = 8192;
const MAX_CLIENT_ID_LENGTH = 4096;
/** Google registers six at once: two paths on three hosts. */
export const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 512;
const MAX_CLIENT_NAME_LENGTH = 40;

type SealedKind = "request" | "code" | "access" | "refresh" | "reviewLogin" | "chatgptPair";

const SEALED_PREFIX: Record<SealedKind, string> = {
  request: "gyq_",
  code: "gyc_",
  access: "gya_",
  refresh: "gyr_",
  reviewLogin: "gyrl_",
  chatgptPair: "gyp_",
};

export type ClientAuthMethod = "none" | "client_secret_basic" | "client_secret_post";

export interface ConnectorClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  issuedAt: number;
}

export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
  scope: string;
  exp: number;
}

export interface GrantClaims {
  /** Issued after an explicit declaration for both the user and the student. */
  chatgpt13Plus?: true;
  sessionToken: string;
  clientId: string;
  resource: string;
  scope: string;
}

export interface CodeClaims extends GrantClaims {
  redirectUri: string;
  codeChallenge: string;
  jti: string;
  exp: number;
}

export interface AccessClaims extends GrantClaims {
  exp: number;
}

export interface RefreshClaims extends GrantClaims {
  /** Null only for refresh tokens issued before rotation existed. */
  jti: string | null;
  exp: number | null;
}

export class ConnectorKeys {
  private readonly sealKey: Buffer;
  private readonly clientKey: Buffer;

  constructor(rootSecret: string) {
    if (!rootSecret || rootSecret.length < 32) {
      throw new Error("Connector keys need a root secret of at least 32 characters");
    }
    this.sealKey = Buffer.from(hkdfSync("sha256", rootSecret, "", "gradey-connector-seal-v1", 32));
    this.clientKey = Buffer.from(hkdfSync("sha256", rootSecret, "", "gradey-connector-client-v1", 32));
  }

  // MARK: - Sealed values

  seal(kind: SealedKind, payload: object): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.sealKey, iv);
    cipher.setAAD(Buffer.from(`gradey-connector:${kind}`, "utf8"));
    const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    const sealed = Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
    return `${SEALED_PREFIX[kind]}${sealed}`;
  }

  unseal<T>(kind: SealedKind, value: unknown): T | null {
    if (typeof value !== "string" || value.length > MAX_SEALED_LENGTH) return null;
    const prefix = SEALED_PREFIX[kind];
    if (!value.startsWith(prefix)) return null;
    const raw = Buffer.from(value.slice(prefix.length), "base64url");
    if (raw.length < 12 + 16 + 2) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.sealKey, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(`gradey-connector:${kind}`, "utf8"));
      decipher.setAuthTag(raw.subarray(raw.length - 16));
      const plain = Buffer.concat([
        decipher.update(raw.subarray(12, raw.length - 16)),
        decipher.final(),
      ]).toString("utf8");
      const parsed = JSON.parse(plain);
      return parsed && typeof parsed === "object" ? (parsed as T) : null;
    } catch {
      return null;
    }
  }

  sealAuthorizationRequest(request: AuthorizationRequest): string {
    return this.seal("request", request);
  }

  openAuthorizationRequest(value: unknown, nowMs: number): AuthorizationRequest | null {
    const request = this.unseal<AuthorizationRequest>("request", value);
    if (!request || typeof request.exp !== "number" || request.exp <= nowMs) return null;
    return request;
  }

  issueCode(grant: GrantClaims, redirectUri: string, codeChallenge: string, nowMs: number): string {
    const claims: CodeClaims = {
      ...grant,
      redirectUri,
      codeChallenge,
      jti: newConnectorJti(),
      exp: nowMs + AUTHORIZATION_CODE_TTL_MS,
    };
    return this.seal("code", claims);
  }

  openCode(value: unknown, nowMs: number): CodeClaims | null {
    const claims = this.unseal<CodeClaims>("code", value);
    if (!claims || !isGrant(claims) || typeof claims.exp !== "number" || claims.exp <= nowMs) {
      return null;
    }
    return claims;
  }

  issueAccessToken(grant: GrantClaims, nowMs: number): string {
    const claims: AccessClaims = { ...grant, exp: nowMs + ACCESS_TOKEN_TTL_MS };
    return this.seal("access", claims);
  }

  openAccessToken(value: unknown, nowMs: number): AccessClaims | null {
    const claims = this.unseal<AccessClaims>("access", value);
    if (!claims || !isGrant(claims) || typeof claims.exp !== "number" || claims.exp <= nowMs) {
      return null;
    }
    return claims;
  }

  /**
   * A refresh token is good for one use: the session stores the hash of its
   * jti (see connectorRefreshJtiHash) and the token endpoint swaps it for the
   * next one, so a replayed token no longer matches and ends the session.
   * Gemini is the exception, see isGoogleClient.
   */
  issueRefreshToken(grant: GrantClaims, jti: string, nowMs: number, ttlMs = REFRESH_TOKEN_TTL_MS): string {
    const claims: RefreshClaims = {
      chatgpt13Plus: grant.chatgpt13Plus,
      sessionToken: grant.sessionToken,
      clientId: grant.clientId,
      resource: grant.resource,
      scope: grant.scope,
      jti,
      exp: nowMs + ttlMs,
    };
    return this.seal("refresh", claims);
  }

  openRefreshToken(value: unknown, nowMs: number): RefreshClaims | null {
    const claims = this.unseal<Partial<RefreshClaims>>("refresh", value);
    if (!claims || !isGrant(claims)) return null;
    const grant = {
      chatgpt13Plus: claims.chatgpt13Plus,
      sessionToken: claims.sessionToken!,
      clientId: claims.clientId!,
      resource: claims.resource!,
      scope: claims.scope!,
    };
    if (claims.jti === undefined && claims.exp === undefined) {
      // Issued before rotation: it may be traded once, while the session has
      // no current jti yet, and never after.
      return { ...grant, jti: null, exp: null };
    }
    if (
      typeof claims.jti !== "string" ||
      !isValidJti(claims.jti) ||
      typeof claims.exp !== "number" ||
      claims.exp <= nowMs
    ) {
      return null;
    }
    return { ...grant, jti: claims.jti, exp: claims.exp };
  }

  // MARK: - Stateless client registration (RFC 7591)

  /** Null when the metadata is too long to fit a client id we would accept back. */
  registerClient(params: {
    name: string;
    redirectUris: string[];
    authMethod: ClientAuthMethod;
    nowMs: number;
  }): { client: ConnectorClient; clientSecret: string | null } | null {
    const body = Buffer.from(
      JSON.stringify({
        v: 1,
        n: params.name,
        r: params.redirectUris,
        a: params.authMethod,
        t: Math.floor(params.nowMs / 1000),
      }),
      "utf8",
    ).toString("base64url");
    const clientId = `gcl_${body}.${this.mac(`client:${body}`)}`;
    if (clientId.length > MAX_CLIENT_ID_LENGTH) return null;
    return {
      client: {
        clientId,
        name: params.name,
        redirectUris: params.redirectUris,
        authMethod: params.authMethod,
        issuedAt: Math.floor(params.nowMs / 1000),
      },
      clientSecret: params.authMethod === "none" ? null : this.clientSecretFor(clientId),
    };
  }

  openClient(clientId: unknown): ConnectorClient | null {
    if (typeof clientId !== "string" || clientId.length > MAX_CLIENT_ID_LENGTH) return null;
    const match = /^gcl_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(clientId);
    if (!match) return null;
    const [, body, mac] = match as unknown as [string, string, string];
    if (!safeEqual(mac, this.mac(`client:${body}`))) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      if (
        parsed?.v !== 1 ||
        typeof parsed.n !== "string" ||
        !Array.isArray(parsed.r) ||
        !parsed.r.every((uri: unknown) => typeof uri === "string") ||
        !["none", "client_secret_basic", "client_secret_post"].includes(parsed.a)
      ) {
        return null;
      }
      return {
        clientId,
        name: parsed.n,
        redirectUris: parsed.r,
        authMethod: parsed.a,
        issuedAt: Number(parsed.t) || 0,
      };
    } catch {
      return null;
    }
  }

  verifyClientSecret(client: ConnectorClient, secret: unknown): boolean {
    if (client.authMethod === "none") return true;
    return typeof secret === "string" && safeEqual(secret, this.clientSecretFor(client.clientId));
  }

  private clientSecretFor(clientId: string): string {
    return this.mac(`secret:${clientId}`);
  }

  private mac(value: string): string {
    return createHmac("sha256", this.clientKey).update(value, "utf8").digest("base64url");
  }
}

export function newConnectorJti(): string {
  return randomBytes(16).toString("base64url");
}

function isValidJti(value: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(value);
}

/** What the session stores for a refresh token: never the jti itself. */
export function connectorRefreshJtiHash(jti: string): string {
  return createHash("sha256").update(`gradey-connector-refresh:${jti}`, "utf8").digest("hex");
}

function isGrant(value: Partial<GrantClaims>): boolean {
  return (
    typeof value.sessionToken === "string" &&
    value.sessionToken.length > 0 &&
    typeof value.clientId === "string" &&
    typeof value.resource === "string" &&
    typeof value.scope === "string"
  );
}

function safeEqual(a: string, b: string): boolean {
  const first = Buffer.from(a, "utf8");
  const second = Buffer.from(b, "utf8");
  return first.length === second.length && timingSafeEqual(first, second);
}

// MARK: - PKCE (RFC 7636, S256 only)

export function isValidCodeChallenge(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function verifyPkce(codeVerifier: unknown, codeChallenge: string): boolean {
  if (typeof codeVerifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
    return false;
  }
  const computed = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return safeEqual(computed, codeChallenge);
}

// MARK: - Registration metadata

/** Validates one redirect URI a client wants to register. */
export function normalizeRedirectUri(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REDIRECT_URI_LENGTH) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password) return null;
  if (url.protocol === "https:") return value;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return value;
  return null;
}

export function normalizeRedirectUris(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REDIRECT_URIS) return null;
  const uris: string[] = [];
  for (const item of value) {
    const uri = normalizeRedirectUri(item);
    if (!uri) return null;
    if (!uris.includes(uri)) uris.push(uri);
  }
  return uris;
}

/**
 * Exact match, except that a loopback redirect may use any port (RFC 8252
 * 7.3): desktop clients such as Claude Code pick a free port per sign-in.
 */
export function redirectUriMatches(registered: string[], candidate: string): boolean {
  if (registered.includes(candidate)) return true;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || !isLoopbackHost(url.hostname)) return false;
  return registered.some((entry) => {
    try {
      const known = new URL(entry);
      return (
        known.protocol === "http:" &&
        known.hostname === url.hostname &&
        known.pathname === url.pathname &&
        known.search === url.search
      );
    } catch {
      return false;
    }
  });
}

export function redirectHost(redirectUri: string): string {
  try {
    return new URL(redirectUri).hostname.replace(/\.$/, "");
  } catch {
    return "";
  }
}

/**
 * Assistants we know by the host their authorization codes return to. The
 * name a client registers is its own choice (Claude registers as "claudeai"),
 * while the redirect host is where the code actually goes. Gemini's host is
 * shared, so it counts only because routes.ts turns away any other project.
 */
const KNOWN_ASSISTANT_HOSTS: Record<string, string> = {
  "claude.ai": "Claude",
  "claude.com": "Claude",
  "chatgpt.com": "ChatGPT",
  "chat.openai.com": "ChatGPT",
  "oauth-redirect.googleusercontent.com": "Gemini",
};

// MARK: - Gemini
//
// Gemini returns to a host that every Google account-linking project shares,
// and only the last path segment says whose project it is. Trusting the host
// would show "Gemini" for a stranger's project. So Gradey takes only what an
// operator put into GRADEY_GEMINI_REDIRECT_URIS: exact return addresses copied
// from Gemini's own dialog, or GEMINI_CUSTOM_APPS. Without any, Google is
// refused.

/** The only Google host that may receive an authorization code. */
export const GEMINI_REDIRECT_HOST = "oauth-redirect.googleusercontent.com";
/** Google registers its test environments along with production. */
const GOOGLE_REDIRECT_HOSTS = [
  GEMINI_REDIRECT_HOST,
  "oauth-redirect-sandbox.googleusercontent.com",
  "oauth-redirect-test.googleusercontent.com",
];
const GEMINI_REDIRECT_URI =
  /^https:\/\/oauth-redirect\.googleusercontent\.com\/[ra]\/([A-Za-z0-9][A-Za-z0-9._~-]{2,199})$/;

/**
 * The one pattern the setting understands: custom apps that people add in
 * Gemini. Each user and app gets its own id after this prefix, so a list can't
 * hold them. A Google Cloud project can't pass for one, because project ids
 * have no underscore.
 */
export const GEMINI_CUSTOM_APPS = `https://${GEMINI_REDIRECT_HOST}/r/user_bound_custom-mcp-*`;
const GEMINI_CUSTOM_APP_ID = /^user_bound_custom-mcp-[A-Za-z0-9][A-Za-z0-9._-]{7,149}$/;

/** Project ids from a comma list of complete production addresses, or GEMINI_CUSTOM_APPS; anything else is dropped. */
export function parseGeminiRedirectUris(value: string | undefined): string[] {
  const ids = (value ?? "").split(",").map((entry) => entry.trim()).flatMap((entry) =>
    entry === GEMINI_CUSTOM_APPS ? entry : GEMINI_REDIRECT_URI.exec(entry)?.[1] ?? []);
  return [...new Set(ids)];
}

function isGoogleRedirect(redirectUri: string): boolean {
  return GOOGLE_REDIRECT_HOSTS.includes(redirectHost(redirectUri));
}

/**
 * A client registered with Google's addresses. Google repeats one refresh
 * token for the whole connection and treats a new one as optional, so for
 * these clients the token stays the same. RFC 9700 4.14.2 allows that only
 * for a client that proves itself with a secret.
 */
export function isGoogleClient(client: Pick<ConnectorClient, "redirectUris">): boolean {
  return client.redirectUris.some(isGoogleRedirect);
}

/**
 * True for a client that has nothing to do with Google, and for a Google one
 * whose every address belongs to a single project that the list allows.
 */
export function mayRegisterRedirects(redirectUris: string[], geminiProjects: string[]): boolean {
  if (!redirectUris.some(isGoogleRedirect)) return true;
  const id = redirectUris[0]!.split("/").at(-1)!;
  const allowed = geminiProjects.some((project) =>
    project === GEMINI_CUSTOM_APPS ? GEMINI_CUSTOM_APP_ID.test(id) : project === id);
  const known = GOOGLE_REDIRECT_HOSTS.flatMap((host) => [`https://${host}/r/${id}`, `https://${host}/a/${id}`]);
  return allowed && redirectUris.every((uri) => known.includes(uri));
}

/** Checked on every step, so taking a project off the list also stops its existing connections. */
export function isClientAllowed(client: ConnectorClient, geminiProjects: string[]): boolean {
  return !isGoogleClient(client) ||
    (client.authMethod !== "none" && mayRegisterRedirects(client.redirectUris, geminiProjects));
}

/** School data never goes to Google's sandbox or test environment. */
export function mayReceiveCode(redirectUri: string): boolean {
  return !isGoogleRedirect(redirectUri) || redirectHost(redirectUri) === GEMINI_REDIRECT_HOST;
}

export function isChatGPTCallback(redirectUri: string): boolean {
  return KNOWN_ASSISTANT_HOSTS[redirectHost(redirectUri)] === "ChatGPT";
}

/** What the phone shows under a connector whose redirect host we know. */
export const CONNECTOR_OS_NAME = "AI connector";
/** What the phone shows under any other connector, so the name alone never vouches for it. */
export const UNVERIFIED_CONNECTOR_OS_NAME = "Unverified AI connector";
export const UNVERIFIED_CONNECTOR_NAME = "AI assistant";

/**
 * Names only a known assistant host may carry. Matched against the client
 * name folded to ASCII letters, so "C l a u d e", "ChatGPT™" or "Cl4ude"
 * count too.
 */
const RESERVED_NAME_FRAGMENTS = [
  "claude", "anthropic", "chatgpt", "openai", "gpt", "gemini", "google", "gradey", "gradely",
];

const LOOKALIKE_DIGITS: Record<string, string> = {
  "0": "o",
  "1": "l",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  "$": "s",
  "|": "l",
};

export function impersonatesKnownAssistant(name: string): boolean {
  const folded = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[013457@$|]/g, (char) => LOOKALIKE_DIGITS[char] ?? char)
    .replace(/[^a-z]/g, "");
  const variants = [folded, folded.replace(/i/g, "l"), folded.replace(/l/g, "i")];
  return variants.some((variant) => RESERVED_NAME_FRAGMENTS.some((fragment) => variant.includes(fragment)));
}

export interface ConnectorIdentity {
  /** The name the consent page, the phone and Linked devices show. */
  name: string;
  /** Where the authorization code goes once the user approves. */
  host: string;
  /** True only when the redirect host belongs to an assistant we know. */
  verified: boolean;
}

/**
 * Who the user is about to hand their school data to. A known host gets its
 * assistant's name; any other client keeps its own name unless it borrows a
 * known assistant's, and is marked unverified either way.
 */
export function connectorIdentity(clientName: string, redirectUri: string): ConnectorIdentity {
  const host = redirectHost(redirectUri);
  const known = Object.hasOwn(KNOWN_ASSISTANT_HOSTS, host) ? KNOWN_ASSISTANT_HOSTS[host] : undefined;
  if (known) return { name: known, host, verified: true };
  const name = impersonatesKnownAssistant(clientName) ? UNVERIFIED_CONNECTOR_NAME : clientName;
  return { name, host, verified: false };
}

/** Same fields for challenge previews, approvals and already linked devices. */
export function connectionDetails(challenge: {
  userAgentFamily: string;
  osName: string;
  deviceLabel: string;
}) {
  if (challenge.userAgentFamily !== CONNECTOR_USER_AGENT_FAMILY) {
    return { connectionKind: challenge.userAgentFamily && challenge.userAgentFamily !== "unknown:unknown"
      ? "browser" as const : "unknown" as const };
  }
  const host = /\(([^()\s]+)\)$/.exec(challenge.deviceLabel)?.[1] ?? "";
  return {
    connectionKind: "connector" as const,
    connectorHost: host,
    connectorVerified: challenge.osName === CONNECTOR_OS_NAME && Object.hasOwn(KNOWN_ASSISTANT_HOSTS, host),
  };
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** A short, printable name for Linked devices and the phone's approval sheet. */
export function sanitizeClientName(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\p{C}<>]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CLIENT_NAME_LENGTH)
    .trim();
  return cleaned || "AI assistant";
}

export function parseClientAuthMethod(value: unknown): ClientAuthMethod | null {
  // RFC 7591 2: an omitted method means client_secret_basic.
  if (value == null) return "client_secret_basic";
  if (value === "none" || value === "client_secret_basic" || value === "client_secret_post") {
    return value;
  }
  return null;
}
