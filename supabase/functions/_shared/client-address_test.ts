import { clientAddressOf, rateLimitKeyOf } from "./client-address.ts";

function equal(actual: unknown, expected: unknown, message: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("only the edge's own header names the caller", () => {
  equal(
    clientAddressOf(new Headers({ "cf-connecting-ip": " 203.0.113.7 ", "x-forwarded-for": "198.51.100.1" })),
    "203.0.113.7",
    "Cloudflare's address wins",
  );
  equal(clientAddressOf(new Headers({ "x-forwarded-for": "198.51.100.1" })), null, "X-Forwarded-For is ignored");
  equal(clientAddressOf(new Headers({ "x-real-ip": "198.51.100.1" })), null, "X-Real-IP is ignored");
  equal(clientAddressOf(new Headers()), null, "no address");
});

Deno.test("one IPv6 /64 is one client", () => {
  const key = rateLimitKeyOf("2001:db8:1:2::1");
  equal(key, "2001:db8:1:2::/64", "prefix");
  equal(rateLimitKeyOf("2001:0db8:0001:0002:ffff:eeee:dddd:cccc"), key, "same /64, other host");
  equal(rateLimitKeyOf("2001:DB8:1:2:abcd::9%eth0"), key, "case and zone don't matter");
  equal(rateLimitKeyOf("[2001:db8:1:2::42]"), key, "brackets");
  equal(rateLimitKeyOf("2001:db8:1:3::1"), "2001:db8:1:3::/64", "next /64 is another client");
  equal(rateLimitKeyOf("::1"), "0:0:0:0::/64", "loopback");
});

Deno.test("IPv4 stays a whole address", () => {
  equal(rateLimitKeyOf("203.0.113.7"), "203.0.113.7", "IPv4");
  equal(rateLimitKeyOf("203.0.113.8"), "203.0.113.8", "neighbour is another client");
  equal(rateLimitKeyOf("::ffff:203.0.113.7"), "203.0.113.7", "IPv4-mapped");
  equal(rateLimitKeyOf("::ffff:cb00:7107"), "203.0.113.7", "IPv4-mapped in hex");
});

Deno.test("anything that isn't an IP has no key", () => {
  for (
    const value of [
      "",
      "local",
      "256.1.1.1",
      "1.2.3",
      "1:2:3:4:5:6:7:8:9",
      "1::2::3",
      "2001:db8::g",
      "1:2:3:4:5:6:7::8:9",
    ]
  ) {
    equal(rateLimitKeyOf(value), null, value || "empty");
  }
});
