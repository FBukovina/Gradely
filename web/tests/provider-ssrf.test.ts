import { describe, expect, it } from "vitest";
import { createServer } from "node:net";
import { Agent } from "undici";
import {
  createSafeProviderLookup,
  isForbiddenIPAddress,
  requireProviderHost,
  requireSafeProviderURL,
} from "../src/server/security.ts";

type Address = { address: string; family: number };

function fakeDns(records: Record<string, Address[]>) {
  const calls: string[] = [];
  const dnsLookup = (
    hostname: string,
    _options: unknown,
    callback: (err: NodeJS.ErrnoException | null, addresses: Address[]) => void,
  ) => {
    calls.push(hostname);
    const found = records[hostname];
    if (!found) {
      const err: NodeJS.ErrnoException = new Error("not found");
      err.code = "ENOTFOUND";
      callback(err, []);
      return;
    }
    callback(null, found);
  };
  return { dnsLookup, calls };
}

function runLookup(lookup: ReturnType<typeof createSafeProviderLookup>, hostname: string, all: boolean) {
  return new Promise<{ err: NodeJS.ErrnoException | null; address: unknown; family?: number }>((resolve) => {
    lookup(hostname, { all }, (err, address, family) => resolve({ err, address, family }));
  });
}

describe("school URL SSRF protection", () => {
  it("rejects non-routable IPv4 and IPv6 addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "192.88.99.1",
      "::",
      "::1",
      "::7f00:1",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "64:ff9b:1::1",
      "2002:a00:1::",
      "2001:0:4136:e378::1",
      "2001:db8::1",
      "fd00::1",
      "fe80::1%eth0",
      "ff02::1",
      "garbage",
    ]) {
      expect(isForbiddenIPAddress(address), address).toBe(true);
    }
    for (const address of ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"]) {
      expect(isForbiddenIPAddress(address), address).toBe(false);
    }
  });

  it("rejects IPv6 transition literals in school URLs", () => {
    for (const url of [
      "https://[::7f00:1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[64:ff9b::a9fe:a9fe]/",
      "https://[2002:7f00:1::]/",
    ]) {
      expect(() => requireSafeProviderURL(url), url).toThrow();
    }
    expect(requireSafeProviderURL("https://[2606:4700:4700::1111]/")).toBe(
      "https://[2606:4700:4700::1111]/",
    );
  });

  it("refuses a public name that resolves to a private or loopback address", async () => {
    const { dnsLookup } = fakeDns({
      "loopback.example.com": [{ address: "127.0.0.1", family: 4 }],
      "private.example.com": [{ address: "10.0.0.1", family: 4 }],
      "mixed.example.com": [
        { address: "93.184.215.14", family: 4 },
        { address: "fd00::1", family: 6 },
      ],
    });
    const lookup = createSafeProviderLookup(dnsLookup);
    for (const host of ["loopback.example.com", "private.example.com", "mixed.example.com"]) {
      for (const all of [true, false]) {
        const result = await runLookup(lookup, host, all);
        expect(result.err?.code, host).toBe("ESCHOOLHOSTBLOCKED");
      }
    }
  });

  it("passes a name that resolves only to public addresses", async () => {
    const { dnsLookup } = fakeDns({
      "school.example.com": [
        { address: "93.184.215.14", family: 4 },
        { address: "2606:4700:4700::1111", family: 6 },
      ],
    });
    const lookup = createSafeProviderLookup(dnsLookup);
    const single = await runLookup(lookup, "school.example.com", false);
    expect(single).toEqual({ err: null, address: "93.184.215.14", family: 4 });
    const all = await runLookup(lookup, "school.example.com", true);
    expect(all.err).toBeNull();
    expect(all.address).toHaveLength(2);
  });

  it("fails the request before a socket is opened to a private address", async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const { dnsLookup, calls } = fakeDns({ "internal.example.com": [{ address: "127.0.0.1", family: 4 }] });
    const dispatcher = new Agent({ connect: { lookup: createSafeProviderLookup(dnsLookup) } });
    try {
      const error = await fetch(`https://internal.example.com:${port}/api/3/marks`, {
        dispatcher,
      } as RequestInit).catch((err: unknown) => err as Error & { cause?: { code?: string } });
      expect(error).toBeInstanceOf(Error);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe("ESCHOOLHOSTBLOCKED");
      expect(calls).toEqual(["internal.example.com"]);
      expect(connections).toBe(0);
    } finally {
      await dispatcher.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps EduPage on edupage.org", () => {
    expect(() => requireProviderHost("eduPage", "https://evil.example.com/")).toThrow();
    expect(() => requireProviderHost("eduPage", "https://school.edupage.org/")).not.toThrow();
    expect(() => requireProviderHost("bakalari", "https://skola.example.cz/")).not.toThrow();
  });
});
