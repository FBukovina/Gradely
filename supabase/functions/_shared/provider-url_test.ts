import {
  isForbiddenIPAddress,
  providerFetch,
  type ProviderTransport,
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

const PUBLIC_ADDRESS = "93.184.215.14";

/** A connection that answers with `response`, a few bytes per read. */
function fakeConnection(response: string | Uint8Array) {
  const data = typeof response === "string"
    ? new TextEncoder().encode(response)
    : response;
  const sent: number[] = [];
  let offset = 0;
  const state = {
    closed: false,
    sent: () => new TextDecoder().decode(new Uint8Array(sent)),
  };
  const conn = {
    read(buffer: Uint8Array) {
      if (offset >= data.byteLength) return Promise.resolve(null);
      const size = Math.min(buffer.byteLength, data.byteLength - offset, 5);
      buffer.set(data.subarray(offset, offset + size));
      offset += size;
      return Promise.resolve(size);
    },
    write(bytes: Uint8Array) {
      sent.push(...bytes);
      return Promise.resolve(bytes.byteLength);
    },
    close() {
      state.closed = true;
    },
  };
  return { conn, state };
}

function fakeTransport(
  response: string | Uint8Array,
  records: Record<string, string[]> = {
    "school.example.com A": [PUBLIC_ADDRESS],
  },
) {
  const connected: string[] = [];
  const { conn, state } = fakeConnection(response);
  const transport: ProviderTransport = {
    resolveDns: fakeResolver(records),
    connect(address, port, serverName) {
      connected.push(`${address} ${port} ${serverName}`);
      return Promise.resolve(conn);
    },
  };
  return { transport, connected, state };
}

Deno.test("providerFetch connects only to the address it checked (DNS rebinding)", async () => {
  // A rebinding resolver: public on the first lookup, private on every later one.
  let lookups = 0;
  const connected: string[] = [];
  const transport: ProviderTransport = {
    resolveDns(_hostname, type) {
      if (type === "AAAA") return Promise.reject(new Error("NotFound"));
      return Promise.resolve(lookups++ === 0 ? [PUBLIC_ADDRESS] : ["10.0.0.1"]);
    },
    connect(address, port, serverName) {
      connected.push(`${address} ${port} ${serverName}`);
      return Promise.resolve(
        fakeConnection("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
          .conn,
      );
    },
  };

  const response = await providerFetch(
    "https://school.example.com/api/3/marks",
    { redirect: "error" },
    transport,
  );
  if ((await response.text()) !== "ok") throw new Error("Expected body");
  if (lookups !== 1) throw new Error(`Expected one lookup, got ${lookups}`);
  if (connected.join() !== `${PUBLIC_ADDRESS} 443 school.example.com`) {
    throw new Error(`Unexpected connection: ${connected.join()}`);
  }

  // The rebound answer is refused before any connection is opened.
  if (
    !(await rejects(
      providerFetch("https://school.example.com/api/3/marks", {}, transport),
    ))
  ) {
    throw new Error("Expected the private answer to be refused");
  }
  if (connected.length !== 1 || connected.some((c) => c.startsWith("10."))) {
    throw new Error(`Connected to a private address: ${connected.join()}`);
  }
});

Deno.test("providerFetch never connects when any resolved address is private", async () => {
  const { transport, connected } = fakeTransport("HTTP/1.1 200 OK\r\n\r\n", {
    "school.example.com A": [PUBLIC_ADDRESS],
    "school.example.com AAAA": ["fd00::1"],
  });
  if (
    !(await rejects(
      providerFetch("https://school.example.com/", {}, transport),
    ))
  ) {
    throw new Error("Expected rejection");
  }
  if (connected.length !== 0) throw new Error("Expected no connection");
});

Deno.test("providerFetch sends the school host and body over the pinned connection", async () => {
  const { transport, state } = fakeTransport(
    'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{"ok":true}',
  );
  const response = await providerFetch(
    "https://school.example.com/api/login",
    {
      method: "POST",
      headers: { "Accept-Language": "cs-CZ", Host: "169.254.169.254" },
      body: new URLSearchParams({
        client_id: "ANDR",
        grant_type: "refresh_token",
      }),
      redirect: "error",
    },
    transport,
  );
  const json = await response.json();
  if (response.status !== 200 || json.ok !== true) {
    throw new Error("Bad response");
  }
  const sent = state.sent();
  const [head, body] = sent.split("\r\n\r\n");
  const lines = head.split("\r\n");
  if (lines[0] !== "POST /api/login HTTP/1.1") throw new Error(lines[0]);
  if (
    lines.filter((line) => /^host:/i.test(line)).join() !==
      "Host: school.example.com"
  ) {
    throw new Error(`Unexpected Host: ${head}`);
  }
  for (
    const expected of [
      "accept-language: cs-CZ",
      "content-type: application/x-www-form-urlencoded;charset=UTF-8",
      `Content-Length: ${body.length}`,
      "Connection: close",
    ]
  ) {
    if (!lines.includes(expected)) {
      throw new Error(`Missing ${expected}: ${head}`);
    }
  }
  if (body !== "client_id=ANDR&grant_type=refresh_token") throw new Error(body);
  if (!state.closed) throw new Error("Expected the connection to close");
});

Deno.test("providerFetch reads chunked and gzip-encoded responses", async () => {
  const chunked = fakeTransport(
    "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" +
      "5\r\nhello\r\n7;ext=1\r\n, world\r\n0\r\nX-Trailer: 1\r\n\r\n",
  );
  const text = await (await providerFetch(
    "https://school.example.com/",
    {},
    chunked.transport,
  )).text();
  if (text !== "hello, world") throw new Error(`Chunked body: ${text}`);

  const compressed = new Uint8Array(
    await new Response(
      new Blob(["<html>znamky</html>"]).stream().pipeThrough(
        new CompressionStream("gzip"),
      ),
    ).arrayBuffer(),
  );
  const head = new TextEncoder().encode(
    `HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: ${compressed.byteLength}\r\n\r\n`,
  );
  const raw = new Uint8Array(head.byteLength + compressed.byteLength);
  raw.set(head);
  raw.set(compressed, head.byteLength);
  const gzip = fakeTransport(raw);
  const decoded = await providerFetch(
    "https://school.example.com/",
    {},
    gzip.transport,
  );
  if ((await decoded.text()) !== "<html>znamky</html>") {
    throw new Error("Gzip body");
  }
  if (decoded.headers.has("content-encoding")) {
    throw new Error("Encoding header kept");
  }
});

Deno.test("providerFetch does not follow redirects", async () => {
  const redirect =
    "HTTP/1.1 302 Found\r\nLocation: https://169.254.169.254/\r\nContent-Length: 0\r\n\r\n";
  for (const mode of ["error", "follow"] as const) {
    const { transport, connected, state } = fakeTransport(redirect);
    if (
      !(await rejects(
        providerFetch(
          "https://school.example.com/",
          { redirect: mode },
          transport,
        ),
      ))
    ) {
      throw new Error(`Expected redirect rejection for ${mode}`);
    }
    if (connected.length !== 1 || !state.closed) {
      throw new Error("Redirect was followed");
    }
  }
  const manual = fakeTransport(redirect);
  const response = await providerFetch(
    "https://school.example.com/",
    { redirect: "manual" },
    manual.transport,
  );
  if (response.status !== 302 || manual.connected.length !== 1) {
    throw new Error("Expected the 302 itself with redirect: manual");
  }
});

Deno.test("providerFetch rejects truncated and malformed responses", async () => {
  const responses = [
    "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nshort",
    "HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n0\r\n\r\n",
    "HTTP/1.1 200 OK\r\nContent-Encoding: br\r\nContent-Length: 0\r\n\r\n",
    "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n",
    "HTTP/1.1 200 OK\r\nX: " + "a".repeat(70 * 1024) + "\r\n\r\n",
    "SSH-2.0-OpenSSH\r\n\r\n",
  ];
  for (const raw of responses) {
    const { transport } = fakeTransport(raw);
    const outcome = providerFetch("https://school.example.com/", {}, transport)
      .then((response) => response.text());
    if (!(await rejects(outcome))) {
      throw new Error(`Expected rejection: ${raw.slice(0, 60)}`);
    }
  }
});

Deno.test("providerFetch closes the connection when the caller aborts", async () => {
  const controller = new AbortController();
  let closed = false;
  const transport: ProviderTransport = {
    resolveDns: fakeResolver({ "school.example.com A": [PUBLIC_ADDRESS] }),
    connect() {
      let release: (value: null) => void = () => {};
      return Promise.resolve({
        read: () =>
          new Promise<number | null>((resolve) => (release = resolve)),
        write: (bytes: Uint8Array) => Promise.resolve(bytes.byteLength),
        close: () => {
          closed = true;
          release(null);
        },
      });
    },
  };
  const pending = providerFetch(
    "https://school.example.com/",
    { signal: controller.signal },
    transport,
  );
  setTimeout(() => controller.abort(new Error("timeout")), 10);
  if (!(await rejects(pending)) || !closed) throw new Error("Expected abort");
});
