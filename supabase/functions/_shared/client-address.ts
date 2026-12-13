// Who is calling, for per-client rate limits. Only Cloudflare's
// CF-Connecting-IP is trusted: the edge sets it from the TCP connection and
// overwrites whatever the client sent, while X-Forwarded-For carries any
// value the caller puts first.

/** The caller's IP as the edge saw it; null when the edge gave none. */
export function clientAddressOf(headers: Headers): string | null {
  return headers.get("cf-connecting-ip")?.trim() || null;
}

/**
 * The part of an address one client controls: a whole IPv4 address, or the
 * /64 prefix of an IPv6 address (one subscriber gets at least a /64, so the
 * rest of the address is free to rotate). Null when it isn't an IP.
 */
export function rateLimitKeyOf(address: string): string | null {
  const ip = address.trim();
  const v4 = ipv4Of(ip);
  if (v4) return v4;
  const hextets = ipv6HextetsOf(ip);
  if (!hextets) return null;
  // IPv4-mapped (::ffff:a.b.c.d): the client is the IPv4 address.
  if (hextets.slice(0, 5).every((part) => part === 0) && hextets[5] === 0xffff) {
    return [hextets[6] >> 8, hextets[6] & 0xff, hextets[7] >> 8, hextets[7] & 0xff].join(".");
  }
  return `${hextets.slice(0, 4).map((part) => part.toString(16)).join(":")}::/64`;
}

function ipv4Of(ip: string): string | null {
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return null;
  return parts.map(Number).join(".");
}

function ipv6HextetsOf(raw: string): number[] | null {
  const ip = raw.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip.includes(":")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (half: string): number[] | null => {
    if (half === "") return [];
    const out: number[] = [];
    const groups = half.split(":");
    for (const [index, group] of groups.entries()) {
      if (index === groups.length - 1 && group.includes(".")) {
        const v4 = ipv4Of(group);
        if (!v4) return null;
        const [a, b, c, d] = v4.split(".").map(Number);
        out.push((a << 8) | b, (c << 8) | d);
      } else if (/^[0-9a-f]{1,4}$/.test(group)) {
        out.push(parseInt(group, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}
