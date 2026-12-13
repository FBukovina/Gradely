const forbiddenHostSuffixes = [
  ".localhost",
  ".local",
  ".internal",
  ".home",
  ".lan",
  ".test",
  ".invalid",
];

export function requireSafeProviderURL(value: unknown, label = "Provider URL") {
  if (
    typeof value !== "string" || value.trim().length === 0 ||
    value.length > 2048
  ) {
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
    forbiddenHostSuffixes.some((suffix) => hostname.endsWith(suffix)) ||
    isForbiddenIPv4(hostname) ||
    isForbiddenIPv6(hostname) ||
    (!hostname.includes(".") && !hostname.includes(":"))
  ) {
    throw new Error(`${label} must use a public host`);
  }

  return url.toString();
}

export function providerURLsMatch(first: string, second: string) {
  const firstURL = new URL(first);
  const secondURL = new URL(second);
  return firstURL.origin === secondURL.origin &&
    normalizedPath(firstURL.pathname) === normalizedPath(secondURL.pathname);
}

function normalizedPath(path: string) {
  const normalized = path.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return normalized || "/";
}

function isForbiddenIPv4(hostname: string) {
  const octets = parseIPv4(hostname);
  if (!octets) return false;

  const [first, second, third] = octets;
  return first === 0 ||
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
    (first === 203 && second === 0 && third === 113);
}

function parseIPv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) {
    return null;
  }
  const octets = parts.map(Number);
  // Out-of-range octets are not an address any resolver hands out; treat as unsafe.
  return octets.some((part) => part > 255) ? [0, 0, 0, 0] : octets;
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
    tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    text = text.slice(0, lastColon + 1) + "0:0";
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part ? part.split(":") : []);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const groups = [...head, ...rest];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;

  const total = groups.length;
  if (halves.length === 1 ? total !== 8 : total > 7) return null;
  const filled = [
    ...head,
    ...Array(8 - total).fill("0"),
    ...rest,
  ].map((group) => parseInt(group, 16));
  if (tail.length) filled.splice(6, 2, ...tail);
  return filled;
}

/**
 * Only global unicast (2000::/3) is allowed, minus the special-purpose blocks
 * inside it. Everything outside it is loopback, unspecified, IPv4-compatible
 * (::/96), IPv4-mapped (::ffff:0:0/96), NAT64 (64:ff9b::/96, 64:ff9b:1::/48),
 * discard, unique-local, link-local, site-local or multicast.
 */
function isForbiddenIPv6(hostname: string) {
  const groups = parseIPv6(hostname);
  if (!groups) return hostname.includes(":");

  const [first, second] = groups;
  return (first & 0xe000) !== 0x2000 ||
    (first === 0x2001 && second < 0x0200) || // 2001::/23 incl. Teredo
    (first === 0x2001 && second === 0x0db8) || // documentation
    first === 0x2002 || // 6to4
    (first & 0xfff0) === 0x3ff0; // 3fff::/20 documentation
}

/** Whether a resolved or literal IP address must never be connected to. */
export function isForbiddenIPAddress(address: string) {
  if (address.includes(":")) return isForbiddenIPv6(address);
  if (parseIPv4(address)) return isForbiddenIPv4(address);
  return true;
}

function isIPLiteral(hostname: string) {
  return parseIPv4(hostname) !== null || hostname.includes(":");
}

type ResolveDns = (
  hostname: string,
  recordType: "A" | "AAAA",
) => Promise<string[]>;

const defaultResolveDns: ResolveDns = (hostname, recordType) =>
  Deno.resolveDns(hostname, recordType);

/**
 * Resolves the provider host and refuses it unless every A and AAAA record is
 * a public address, so a public name pointing into a private network cannot
 * pass the text check above.
 */
export async function requirePublicProviderAddress(
  value: string | URL,
  label = "Provider URL",
  resolveDns: ResolveDns = defaultResolveDns,
) {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error(`${label} must be a credential-free HTTPS URL`);
  }
  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
  if (isIPLiteral(hostname)) {
    if (isForbiddenIPAddress(hostname)) {
      throw new Error(`${label} must use a public host`);
    }
    return [hostname];
  }

  const lookups = await Promise.allSettled([
    resolveDns(hostname, "A"),
    resolveDns(hostname, "AAAA"),
  ]);
  const addresses = lookups.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
  if (addresses.length === 0) {
    throw new Error(`${label} host could not be resolved`);
  }
  if (addresses.some(isForbiddenIPAddress)) {
    throw new Error(`${label} must use a public host`);
  }
  return addresses;
}

/**
 * `fetch` for user-supplied school URLs: checks the URL and the addresses its
 * host resolves to right before connecting.
 */
export async function providerFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  url.search = "";
  url.hash = "";
  requireSafeProviderURL(url.toString(), "School URL");
  await requirePublicProviderAddress(url, "School URL");
  return await fetch(input, init);
}

/**
 * EduPage schools all live on `<school>.edupage.org`, and the app only ever
 * builds such URLs. Bakaláři is self-hosted by each school, so it has no host
 * rule beyond the public-HTTPS one.
 */
export function requireProviderHost(provider: string, baseURL: string) {
  if (provider !== "eduPage") return;
  const hostname = new URL(baseURL).hostname.toLowerCase();
  if (hostname !== "edupage.org" && !hostname.endsWith(".edupage.org")) {
    throw new Error("EduPage school URL must be on edupage.org");
  }
}
