import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { lookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent } from "undici";

// MARK: - Cryptographic Tokens & Constant-Time Verification

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function safeCompareHex(firstHex: string, secondHex: string): boolean {
  if (
    typeof firstHex !== "string" ||
    typeof secondHex !== "string" ||
    firstHex.length === 0 ||
    firstHex.length !== secondHex.length
  ) {
    return false;
  }
  const a = Buffer.from(firstHex, "utf8");
  const b = Buffer.from(secondHex, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function safeCompareTokenToHash(rawToken: string | undefined | null, expectedHexHash: string): boolean {
  if (!rawToken || typeof rawToken !== "string" || !expectedHexHash) return false;
  const computed = sha256Hex(rawToken);
  return safeCompareHex(computed, expectedHexHash);
}

// MARK: - AES-256-GCM Provider Secret Encryption (At-Rest Protection)

function deriveEncryptionKey(masterSecret: string): Buffer {
  if (!masterSecret || masterSecret.length < 32) {
    throw new Error("PROVIDER_SECRET_KEY must be set and at least 32 characters long");
  }
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(masterSecret, "utf8"),
      Buffer.from("gradey-web-provider-secret-salt-v1", "utf8"),
      Buffer.from("gradey-web-aes-256-gcm", "utf8"),
      32,
    ),
  );
}

export function encryptProviderSecret(
  payload: Record<string, unknown>,
  masterSecret: string,
): Buffer {
  const sanitized = sanitizeProviderSecret(payload);
  const key = deriveEncryptionKey(masterSecret);
  const iv = randomBytes(12); // 96-bit GCM nonce
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(sanitized), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Binary envelope: [version=1 (1B)] [iv (12B)] [tag (16B)] [ciphertext]
  return Buffer.concat([Buffer.from([1]), iv, authTag, encrypted]);
}

export function decryptProviderSecret(
  envelope: Buffer | Uint8Array,
  masterSecret: string,
): Record<string, unknown> {
  const buf = Buffer.from(envelope);
  if (buf.length < 1 + 12 + 16 || buf[0] !== 1) {
    throw new Error("Invalid encrypted secret envelope");
  }
  const key = deriveEncryptionKey(masterSecret);
  const iv = buf.subarray(1, 13);
  const authTag = buf.subarray(13, 29);
  const ciphertext = buf.subarray(29);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const parsed = JSON.parse(decrypted.toString("utf8"));
  return sanitizeProviderSecret(parsed);
}

// MARK: - Provider Secret Boundary (1:1 with supabase/functions/_shared/provider-secret.ts)

const TOKEN_FIELDS = [
  "provider",
  "baseURL",
  "accessToken",
  "refreshToken",
  "tokenType",
  "expiresAt",
  "pollingSessionEstablishedAt",
  "webSessionEstablishedAt",
];

function asRecord(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asRecords(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function pickStrings(
  source: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (typeof source[key] === "string") {
      out[key] = source[key];
    }
  }
  return out;
}

export function sanitizeProviderSecret(payload: unknown): Record<string, unknown> {
  const rec = asRecord(payload);
  const result = pickStrings(rec, TOKEN_FIELDS);
  if (rec.provider === "eduPage") {
    const eduPage = asRecord(rec.eduPage);
    const sanitizedEdu = pickStrings(eduPage, [
      "sessionID",
      "username",
      "gsecHash",
      "userID",
    ]);
    const studentFields = ["id", "fullName", "classID", "className"];
    if (eduPage.activeStudent != null) {
      sanitizedEdu.activeStudent = pickStrings(asRecord(eduPage.activeStudent), studentFields);
    }
    sanitizedEdu.linkedStudents = asRecords(eduPage.linkedStudents).map((s) =>
      pickStrings(s, studentFields),
    );
    sanitizedEdu.subjects = asRecords(eduPage.subjects).map((s) =>
      pickStrings(s, ["id", "name", "shortName"]),
    );
    result.eduPage = sanitizedEdu;
  }
  return result;
}

export function containsProviderPassword(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsProviderPassword);
  const rec = asRecord(value);
  return Object.entries(rec).some(
    ([key, child]) =>
      /password|passwd|passphrase/i.test(key) || containsProviderPassword(child),
  );
}

export function hasDedicatedBakalariWebSession(payload: unknown): boolean {
  const rec = asRecord(payload);
  return (
    typeof rec.accessToken === "string" &&
    rec.accessToken.trim().length > 0 &&
    typeof rec.refreshToken === "string" &&
    rec.refreshToken.trim().length > 0 &&
    typeof rec.webSessionEstablishedAt === "string" &&
    Number.isFinite(Date.parse(rec.webSessionEstablishedAt))
  );
}

// MARK: - SSRF-Safe School URL Validation (1:1 with supabase/functions/_shared/provider-url.ts)

const FORBIDDEN_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home",
  ".lan",
  ".test",
  ".invalid",
];

function isForbiddenIPv4(hostname: string): boolean {
  const octets = parseIPv4(hostname);
  if (!octets) return false;
  const [first = 0, second = 0, third = 0] = octets;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    first >= 224 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0 && (third === 0 || third === 2)) ||
    (first === 192 && second === 88 && third === 99) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113)
  );
}

function parseIPv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const octets = parts.map(Number);
  // Out-of-range octets are not an address any resolver hands out; treat as unsafe.
  return octets.some((o) => o > 255) ? [0, 0, 0, 0] : octets;
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function parseIPv6(value: string): number[] | null {
  let text = value.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  if (!text.includes(":")) return null;

  let tail: number[] = [];
  const lastColon = text.lastIndexOf(":");
  const last = text.slice(lastColon + 1);
  if (last.includes(".")) {
    const octets = parseIPv4(last);
    if (!octets) return null;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    tail = [(a << 8) | b, (c << 8) | d];
    text = `${text.slice(0, lastColon + 1)}0:0`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string | undefined) => (part ? part.split(":") : []);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const total = head.length + rest.length;
  if ([...head, ...rest].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (halves.length === 1 ? total !== 8 : total > 7) return null;
  const groups = [...head, ...Array<string>(8 - total).fill("0"), ...rest].map((g) =>
    parseInt(g, 16),
  );
  if (tail.length) groups.splice(6, 2, ...tail);
  return groups;
}

/**
 * Only global unicast (2000::/3) is allowed, minus the special-purpose blocks
 * inside it. Everything outside it is loopback, unspecified, IPv4-compatible
 * (::/96), IPv4-mapped (::ffff:0:0/96), NAT64 (64:ff9b::/96, 64:ff9b:1::/48),
 * discard, unique-local, link-local, site-local or multicast.
 */
function isForbiddenIPv6(hostname: string): boolean {
  const groups = parseIPv6(hostname);
  if (!groups) return hostname.includes(":");
  const [first = 0, second = 0] = groups;
  return (
    (first & 0xe000) !== 0x2000 ||
    (first === 0x2001 && second < 0x0200) || // 2001::/23 incl. Teredo
    (first === 0x2001 && second === 0x0db8) || // documentation
    first === 0x2002 || // 6to4
    (first & 0xfff0) === 0x3ff0 // 3fff::/20 documentation
  );
}

/** Whether a resolved or literal IP address must never be connected to. */
export function isForbiddenIPAddress(address: string): boolean {
  if (address.includes(":")) return isForbiddenIPv6(address);
  if (parseIPv4(address)) return isForbiddenIPv4(address);
  return true;
}

type LookupAddress = { address: string; family: number };
type DnsLookupAll = (
  hostname: string,
  options: { all: true; family?: number; hints?: number },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/**
 * A `lookup` for outgoing sockets to school servers. It resolves every A and
 * AAAA record and fails before connecting unless all of them are public, so
 * the address checked is the address connected to (no DNS rebinding window).
 */
export function createSafeProviderLookup(
  dnsLookup: DnsLookupAll = lookup as unknown as DnsLookupAll,
): LookupFunction {
  return (hostname, options, callback) => {
    const requested = options?.family as number | string | undefined;
    const family = requested === "IPv4" ? 4 : requested === "IPv6" ? 6 : Number(requested ?? 0) || 0;
    dnsLookup(hostname, { all: true, family, hints: options?.hints }, (err, addresses) => {
      if (err) return callback(err, "");
      if (!addresses?.length || addresses.some((a) => isForbiddenIPAddress(a.address))) {
        const blocked: NodeJS.ErrnoException = new Error("School URL must use a public host");
        blocked.code = "ESCHOOLHOSTBLOCKED";
        return callback(blocked, "");
      }
      if (options?.all) return callback(null, addresses);
      const [first] = addresses;
      return callback(null, first!.address, first!.family);
    });
  };
}

/** Connection pool for school servers; every new socket goes through the safe lookup. */
export const schoolProviderDispatcher = new Agent({
  connect: { lookup: createSafeProviderLookup() },
});

/** `fetch` for user-supplied school URLs, pinned to the addresses the safe lookup approved. */
export const schoolProviderFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, dispatcher: schoolProviderDispatcher } as RequestInit);

export function requireSafeProviderURL(value: unknown, label = "Provider URL"): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 2048) {
    throw new Error(`${label} is invalid`);
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${label} is invalid`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${label} must be a credential-free HTTPS URL`);
  }
  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    FORBIDDEN_HOST_SUFFIXES.some((s) => hostname.endsWith(s)) ||
    isForbiddenIPv4(hostname) ||
    isForbiddenIPv6(hostname) ||
    (!hostname.includes(".") && !hostname.includes(":"))
  ) {
    throw new Error(`${label} must use a public host`);
  }
  return url.toString();
}

export function providerURLsMatch(first: string, second: string): boolean {
  const a = new URL(first);
  const b = new URL(second);
  const norm = (p: string) => p.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  return a.origin === b.origin && norm(a.pathname) === norm(b.pathname);
}

/**
 * EduPage schools all live on `<school>.edupage.org`. Bakaláři is self-hosted
 * by each school, so it has no host rule beyond the public-HTTPS one.
 */
export function requireProviderHost(provider: string, baseURL: string): void {
  if (provider !== "eduPage") return;
  const hostname = new URL(baseURL).hostname.toLowerCase();
  if (hostname !== "edupage.org" && !hostname.endsWith(".edupage.org")) {
    throw new Error("EduPage school URL must be on edupage.org");
  }
}

// MARK: - User-Agent & Device Metadata Parser

export interface BrowserDeviceInfo {
  browserName: string;
  osName: string;
  deviceLabel: string;
  userAgentFamily: string;
}

export function parseBrowserDeviceMetadata(headers: Headers): BrowserDeviceInfo {
  const ua = (headers.get("user-agent") ?? "").slice(0, 512);
  const chUa = (headers.get("sec-ch-ua") ?? "").slice(0, 256);

  let browserName = "Web Browser";
  if (/Arc\//i.test(ua) || /"Arc"/i.test(chUa)) {
    browserName = "Arc";
  } else if (/Brave/i.test(ua) || /"Brave"/i.test(chUa)) {
    browserName = "Brave";
  } else if (/Edg\//i.test(ua) || /"Microsoft Edge"/i.test(chUa)) {
    browserName = "Edge";
  } else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) {
    browserName = "Opera";
  } else if (/Firefox\//i.test(ua) || /Zen\//i.test(ua)) {
    browserName = /Zen\//i.test(ua) ? "Zen Browser" : "Firefox";
  } else if (/Chrome\//i.test(ua) || /CriOS\//i.test(ua)) {
    browserName = "Chrome";
  } else if (/Safari\//i.test(ua) && /Version\//i.test(ua)) {
    browserName = "Safari";
  }

  let osName = "Desktop";
  if (/iPad/i.test(ua)) {
    osName = "iPadOS";
  } else if (/iPhone|iPod/i.test(ua)) {
    osName = "iOS";
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    osName = "macOS";
  } else if (/Windows NT/i.test(ua)) {
    osName = "Windows";
  } else if (/CrOS/i.test(ua)) {
    osName = "ChromeOS";
  } else if (/Android/i.test(ua)) {
    osName = "Android";
  } else if (/Linux/i.test(ua)) {
    osName = "Linux";
  }

  const deviceLabel = `${browserName} · ${osName}`;
  const userAgentFamily = `${browserName.toLowerCase()}:${osName.toLowerCase()}`;
  return { browserName, osName, deviceLabel, userAgentFamily };
}

// MARK: - Cookie Handling (HttpOnly, Secure, SameSite=Lax, __Host- support)

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const rawKey = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    if (!rawKey) continue;
    try {
      result[rawKey] = decodeURIComponent(rawVal);
    } catch {
      result[rawKey] = rawVal;
    }
  }
  return result;
}

export interface CookieOptions {
  secure: boolean;
  maxAgeSeconds: number;
  path?: string;
  sameSite?: "Lax" | "Strict";
}

export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-gradey_session" : "gradey_session";
}

/**
 * A random key the browser keeps for a year, across sign-outs. A passkey wakes
 * the sleeping session saved under it.
 */
export function browserKeyCookieName(secure: boolean): string {
  return secure ? "__Host-gradey_browser" : "gradey_browser";
}

export function isBrowserKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

/** What a browser key is stored as (the Supabase gateway hashes it the same way). */
export function browserKeyHash(value: unknown): string | null {
  return isBrowserKey(value) ? sha256Hex(`gradey-browser:${value}`) : null;
}

export function pairingCookieName(secure: boolean): string {
  return secure ? "__Host-gradey_qr" : "gradey_qr";
}

export function serializeHttpOnlyCookie(
  name: string,
  value: string,
  options: CookieOptions,
): string {
  // RFC 6265bis: __Host- cookies MUST have Secure, Path=/, and NO Domain attribute.
  const path = name.startsWith("__Host-") ? "/" : (options.path ?? "/");
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${path}`,
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
    "HttpOnly",
    `SameSite=${options.sameSite ?? "Lax"}`,
  ];
  if (options.secure || name.startsWith("__Host-")) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function isSecureRequest(req: Request, forceSecureCookies?: boolean): boolean {
  if (forceSecureCookies === true) return true;
  if (forceSecureCookies === false) return false;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

// MARK: - CSRF & Origin Verification

export function verifySameOriginRequest(req: Request, allowedOrigins: Set<string>): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const origin = req.headers.get("origin");
  if (origin) {
    if (allowedOrigins.size > 0 && allowedOrigins.has(origin)) return true;
    try {
      const reqUrl = new URL(req.url);
      const fwdHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
      const fwdProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? reqUrl.protocol.replace(":", "");
      const expectedOrigin = fwdHost ? `${fwdProto}://${fwdHost}` : reqUrl.origin;
      return origin === expectedOrigin || origin === reqUrl.origin;
    } catch {
      return false;
    }
  }

  // Browser state-changing fetch calls from same-origin always send Origin or custom header.
  return req.headers.get("x-gradey-client") === "web-v1";
}

// MARK: - Sliding-Window Rate Limiter

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= this.maxRequests) {
      this.buckets.set(key, timestamps);
      return false;
    }
    timestamps.push(nowMs);
    this.buckets.set(key, timestamps);
    if (this.buckets.size > 5000) {
      for (const [k, list] of this.buckets) {
        if (list.every((t) => t <= cutoff)) this.buckets.delete(k);
      }
    }
    return true;
  }
}

export function clientIpHash(req: Request): string {
  const raw =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip")?.trim() ??
    "local";
  return sha256Hex(`gradey-ip-salt-v1:${raw}`).slice(0, 32);
}
