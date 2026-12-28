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

type ProviderConn = {
  read(buffer: Uint8Array): Promise<number | null>;
  write(data: Uint8Array): Promise<number>;
  close(): void;
};

export type ProviderTransport = {
  resolveDns: ResolveDns;
  /**
   * Opens a connection to an address that already passed the checks, with TLS
   * naming `serverName` so SNI and certificate checks still use the school host.
   */
  connect(
    address: string,
    port: number,
    serverName: string,
  ): Promise<ProviderConn>;
};

const defaultTransport: ProviderTransport = {
  resolveDns: defaultResolveDns,
  async connect(address, port, serverName) {
    const tcp = await Deno.connect({ hostname: address, port });
    try {
      return await Deno.startTls(tcp, { hostname: serverName });
    } catch (error) {
      try {
        tcp.close();
      } catch {
        // startTls may already have closed it.
      }
      throw error;
    }
  },
};

const MAX_RESPONSE_HEAD_BYTES = 64 * 1024;
const MAX_RESPONSE_HEADERS = 128;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HOP_BY_HOP_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * `fetch` for user-supplied school URLs. The host is resolved once, every
 * address is checked, and the request goes over HTTP/1.1 to one of exactly
 * those addresses, so DNS cannot answer differently between the check and the
 * connection. Redirects are never followed; with `redirect: "manual"` the 3xx
 * response is returned as is, otherwise it is an error.
 */
export async function providerFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  transport: ProviderTransport = defaultTransport,
): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const checked = new URL(url);
  checked.search = "";
  checked.hash = "";
  requireSafeProviderURL(checked.toString(), "School URL");
  const addresses = await requirePublicProviderAddress(
    url,
    "School URL",
    transport.resolveDns,
  );

  const signal = request.signal;
  signal.throwIfAborted();
  const body = request.body
    ? new Uint8Array(await request.arrayBuffer())
    : null;
  const serverName = url.hostname.replace(/^\[/, "").replace(/\]$/, "");
  const port = url.port ? Number(url.port) : 443;

  const conn = await connectToFirst(
    addresses,
    port,
    serverName,
    transport,
    signal,
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    try {
      conn.close();
    } catch {
      // Already closed by the peer.
    }
  };
  signal.addEventListener("abort", close, { once: true });

  try {
    await writeAll(conn, encodeRequest(request, url, body));
    const reader = new ConnReader(conn);
    let head = await readResponseHead(reader);
    for (let informational = 0; head.status < 200; informational++) {
      if (head.status === 101 || informational >= 8) {
        throw new Error("provider_protocol_error");
      }
      head = await readResponseHead(reader);
    }

    if (REDIRECT_STATUSES.has(head.status) && request.redirect !== "manual") {
      throw new TypeError("School URL redirect is not followed");
    }

    const hasBody = request.method !== "HEAD" && head.status !== 204 &&
      head.status !== 304;
    let stream: ReadableStream<Uint8Array> | null = null;
    if (hasBody) {
      stream = streamFrom(readBody(reader, head.headers), close, signal);
      stream = decodeContent(stream, head.headers);
    } else {
      close();
    }

    let response: Response;
    try {
      response = new Response(stream, {
        status: head.status,
        statusText: head.statusText,
        headers: head.headers,
      });
    } catch {
      response = new Response(stream, {
        status: head.status,
        headers: head.headers,
      });
    }
    return response;
  } catch (error) {
    close();
    if (signal.aborted) throw signal.reason;
    throw error;
  }
}

async function connectToFirst(
  addresses: string[],
  port: number,
  serverName: string,
  transport: ProviderTransport,
  signal: AbortSignal,
) {
  let lastError: unknown = new Error("School URL host could not be reached");
  for (const address of addresses) {
    signal.throwIfAborted();
    const attempt = transport.connect(address, port, serverName);
    try {
      return await untilAborted(attempt, signal);
    } catch (error) {
      if (signal.aborted) {
        attempt.then((conn) => conn.close(), () => {});
        throw signal.reason;
      }
      lastError = error;
    }
  }
  throw lastError;
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() =>
      signal.removeEventListener("abort", onAbort)
    );
  });
}

function encodeRequest(
  request: Request,
  url: URL,
  body: Uint8Array | null,
) {
  const lines = [`${request.method} ${url.pathname}${url.search} HTTP/1.1`];
  lines.push(`Host: ${url.host}`);
  for (const [name, value] of request.headers) {
    if (!HOP_BY_HOP_HEADERS.has(name) && !name.startsWith("proxy-")) {
      lines.push(`${name}: ${value}`);
    }
  }
  if (!request.headers.has("accept")) lines.push("Accept: */*");
  if (!request.headers.has("user-agent")) {
    lines.push(`User-Agent: Deno/${globalThis.Deno?.version?.deno ?? "2"}`);
  }
  lines.push("Accept-Encoding: gzip, deflate");
  lines.push("Connection: close");
  if (body || ["POST", "PUT", "PATCH"].includes(request.method)) {
    lines.push(`Content-Length: ${body?.byteLength ?? 0}`);
  }
  const head = latin1Bytes(lines.join("\r\n") + "\r\n\r\n");
  if (!body) return head;
  const bytes = new Uint8Array(head.byteLength + body.byteLength);
  bytes.set(head);
  bytes.set(body, head.byteLength);
  return bytes;
}

async function writeAll(conn: ProviderConn, data: Uint8Array) {
  let offset = 0;
  while (offset < data.byteLength) {
    offset += await conn.write(data.subarray(offset));
  }
}

class ConnReader {
  #buffer = new Uint8Array(0);
  readonly #conn: ProviderConn;

  constructor(conn: ProviderConn) {
    this.#conn = conn;
  }

  async #fill() {
    const chunk = new Uint8Array(16 * 1024);
    const read = await this.#conn.read(chunk);
    if (read === null) return false;
    const next = new Uint8Array(this.#buffer.byteLength + read);
    next.set(this.#buffer);
    next.set(chunk.subarray(0, read), this.#buffer.byteLength);
    this.#buffer = next;
    return true;
  }

  async readLine(maxBytes: number) {
    while (true) {
      const end = indexOfCRLF(this.#buffer);
      if (end !== -1) {
        if (end > maxBytes) break;
        const line = latin1String(this.#buffer.subarray(0, end));
        this.#buffer = this.#buffer.subarray(end + 2);
        return line;
      }
      if (this.#buffer.byteLength > maxBytes) break;
      if (!(await this.#fill())) throw new Error("provider_protocol_error");
    }
    throw new Error("provider_response_head_too_large");
  }

  /** Up to `maxBytes` bytes, or null when the server closed the connection. */
  async read(maxBytes: number) {
    if (this.#buffer.byteLength === 0 && !(await this.#fill())) return null;
    const size = Math.min(maxBytes, this.#buffer.byteLength);
    const bytes = this.#buffer.slice(0, size);
    this.#buffer = this.#buffer.subarray(size);
    return bytes;
  }
}

function indexOfCRLF(bytes: Uint8Array) {
  for (let index = 0; index + 1 < bytes.byteLength; index++) {
    if (bytes[index] === 13 && bytes[index + 1] === 10) return index;
  }
  return -1;
}

function latin1String(bytes: Uint8Array) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

function latin1Bytes(text: string) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code > 0xff) throw new TypeError("Invalid header value");
    bytes[index] = code;
  }
  return bytes;
}

async function readResponseHead(reader: ConnReader) {
  let budget = MAX_RESPONSE_HEAD_BYTES;
  const take = async () => {
    const line = await reader.readLine(budget);
    budget -= line.length + 2;
    return line;
  };

  const statusLine = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(await take());
  if (!statusLine) throw new Error("provider_protocol_error");
  const status = Number(statusLine[1]);
  if (status < 100 || status > 599) throw new Error("provider_protocol_error");

  const headers = new Headers();
  for (let count = 0;; count++) {
    const line = await take();
    if (line === "") break;
    const colon = line.indexOf(":");
    if (
      count >= MAX_RESPONSE_HEADERS || colon <= 0 || /^[ \t]/.test(line)
    ) {
      throw new Error("provider_protocol_error");
    }
    try {
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    } catch {
      throw new Error("provider_protocol_error");
    }
  }
  return { status, statusText: statusLine[2] ?? "", headers };
}

async function* readBody(
  reader: ConnReader,
  headers: Headers,
): AsyncGenerator<Uint8Array> {
  const transferEncoding = headers.get("transfer-encoding");
  if (transferEncoding !== null) {
    if (transferEncoding.trim().toLowerCase() !== "chunked") {
      throw new Error("provider_protocol_error");
    }
    headers.delete("transfer-encoding");
    yield* readChunked(reader);
    return;
  }

  const contentLength = headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d{1,15}$/.test(contentLength.trim())) {
      throw new Error("provider_protocol_error");
    }
    yield* readExactly(reader, Number(contentLength.trim()));
    return;
  }

  while (true) {
    const bytes = await reader.read(64 * 1024);
    if (bytes === null) return;
    yield bytes;
  }
}

async function* readExactly(reader: ConnReader, length: number) {
  let remaining = length;
  while (remaining > 0) {
    const bytes = await reader.read(Math.min(remaining, 64 * 1024));
    if (bytes === null) throw new Error("provider_protocol_error");
    remaining -= bytes.byteLength;
    yield bytes;
  }
}

async function* readChunked(reader: ConnReader) {
  while (true) {
    const sizeLine = await reader.readLine(1024);
    const size = /^([0-9a-fA-F]{1,8})[ \t]*(?:;.*)?$/.exec(sizeLine);
    if (!size) throw new Error("provider_protocol_error");
    const length = parseInt(size[1], 16);
    if (length === 0) break;
    yield* readExactly(reader, length);
    if ((await reader.readLine(2)) !== "") {
      throw new Error("provider_protocol_error");
    }
  }
  let trailers = 0;
  while ((await reader.readLine(8 * 1024)) !== "") {
    if (++trailers > MAX_RESPONSE_HEADERS) {
      throw new Error("provider_protocol_error");
    }
  }
}

function streamFrom(
  chunks: AsyncGenerator<Uint8Array>,
  close: () => void,
  signal: AbortSignal,
) {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await chunks.next();
        if (done) {
          close();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        close();
        controller.error(signal.aborted ? signal.reason : error);
      }
    },
    cancel() {
      close();
    },
  });
}

function decodeContent(
  stream: ReadableStream<Uint8Array>,
  headers: Headers,
) {
  const encoding = headers.get("content-encoding")?.trim().toLowerCase();
  if (!encoding || encoding === "identity") return stream;
  const format = encoding === "gzip" || encoding === "x-gzip"
    ? "gzip"
    : encoding === "deflate"
    ? "deflate"
    : null;
  if (!format) {
    stream.cancel().catch(() => {});
    throw new Error("provider_protocol_error");
  }
  headers.delete("content-encoding");
  headers.delete("content-length");
  return stream.pipeThrough(
    new DecompressionStream(format) as unknown as ReadableWritablePair<
      Uint8Array,
      Uint8Array
    >,
  );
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
