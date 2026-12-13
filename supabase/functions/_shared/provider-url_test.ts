import {
  isForbiddenIPAddress,
  providerURLsMatch,
  requirePublicProviderAddress,
  requireSafeProviderURL,
} from "./provider-url.ts";

Deno.test("provider URLs allow public HTTPS provider endpoints", () => {
  const values = [
    "https://demo.bakalari.cz/",
    "https://school.edupage.org/",
    "https://wss5.strava.cz/WSStravne5_15/WSStravne5.svc",
    "https://[2606:4700:4700::1111]/",
  ];

  for (const value of values) {
    if (requireSafeProviderURL(value) !== value) {
      throw new Error(`Expected unchanged safe URL: ${value}`);
    }
  }
});

Deno.test("provider URLs reject unsafe schemes and network targets", () => {
  const values = [
    "http://school.example.com/",
    "https://localhost/",
    "https://127.0.0.1/",
    "https://10.0.0.1/",
    "https://169.254.169.254/",
    "https://[::1]/",
    "https://[fd00::1]/",
    "https://[::7f00:1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[64:ff9b::a00:1]/",
    "https://[2002:a00:1::]/",
    "https://[2001::1]/",
    "https://[ff02::1]/",
    "https://user:password@example.com/",
    "https://example.com/?redirect=internal",
  ];

  for (const value of values) {
    let rejected = false;
    try {
      requireSafeProviderURL(value);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error(`Expected unsafe URL rejection: ${value}`);
  }
});

Deno.test("provider URL matching normalizes only trailing slashes", () => {
  if (
    !providerURLsMatch(
      "https://school.example.com/application",
      "https://school.example.com/application/",
    )
  ) {
    throw new Error("Expected equivalent provider paths to match");
  }

  if (
    providerURLsMatch(
      "https://school.example.com/application-a/",
      "https://school.example.com/application-b/",
    )
  ) {
    throw new Error("Expected different provider paths not to match");
  }
});

Deno.test("IP classification blocks non-routable IPv4 and IPv6 ranges", () => {
  const forbidden = [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "192.88.99.1",
    "::",
    "::1",
    "::7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2001:0:4136:e378::1",
    "2001:db8::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "not-an-ip",
  ];
  for (const address of forbidden) {
    if (!isForbiddenIPAddress(address)) {
      throw new Error(`Expected forbidden address: ${address}`);
    }
  }

  const allowed = [
    "93.184.215.14",
    "1.1.1.1",
    "2606:4700:4700::1111",
    "2a00:1450:4014:80c::200e",
  ];
  for (const address of allowed) {
    if (isForbiddenIPAddress(address)) {
      throw new Error(`Expected public address: ${address}`);
    }
  }
});

function fakeResolver(records: Record<string, string[]>) {
  return (hostname: string, type: "A" | "AAAA") => {
    const found = records[`${hostname} ${type}`];
    return found
      ? Promise.resolve(found)
      : Promise.reject(new Error("NotFound"));
  };
}

async function rejects(promise: Promise<unknown>) {
  try {
    await promise;
  } catch {
    return true;
  }
  return false;
}

Deno.test("provider hosts resolving to private addresses are rejected", async () => {
  const resolve = fakeResolver({
    "loopback.example.com A": ["127.0.0.1"],
    "private.example.com A": ["10.0.0.1"],
    "mixed.example.com A": ["93.184.215.14"],
    "mixed.example.com AAAA": ["fd00::1"],
    "nat64.example.com AAAA": ["64:ff9b::a9fe:a9fe"],
  });
  for (const host of ["loopback", "private", "mixed", "nat64", "missing"]) {
    const url = `https://${host}.example.com/`;
    if (
      !(await rejects(requirePublicProviderAddress(url, "School URL", resolve)))
    ) {
      throw new Error(`Expected rejection: ${url}`);
    }
  }
});

Deno.test("provider hosts resolving to public addresses pass", async () => {
  const resolve = fakeResolver({
    "school.example.com A": ["93.184.215.14"],
    "school.example.com AAAA": ["2606:4700:4700::1111"],
  });
  const addresses = await requirePublicProviderAddress(
    "https://school.example.com/api/3/marks",
    "School URL",
    resolve,
  );
  if (addresses.length !== 2) throw new Error("Expected both addresses");
});
