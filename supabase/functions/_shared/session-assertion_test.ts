import {
  SESSION_ASSERTION_TTL_MS,
  signSessionAssertion,
  verifySessionAssertion,
} from "./session-assertion.ts";

const KEY = "provider-secret-key-used-only-inside-supabase";
const NOW = Date.parse("2026-12-09T10:00:00Z");
const CLAIMS = {
  sessionId: "8d6f1f43-6d1f-4d8a-9c55-0d5d6f0f2b11",
  userId: "2f0d0b7e-5a3c-4c5e-8f43-1a7c4e1b9d22",
};

Deno.test("a signed assertion verifies to its session and user", () => {
  const assertion = signSessionAssertion(KEY, CLAIMS, NOW);
  assertEquals(verifySessionAssertion(KEY, assertion, NOW + 1000), CLAIMS);
});

Deno.test("an assertion stops working when it expires", () => {
  const assertion = signSessionAssertion(KEY, CLAIMS, NOW);
  assertEquals(
    verifySessionAssertion(KEY, assertion, NOW + SESSION_ASSERTION_TTL_MS - 1),
    CLAIMS,
  );
  assertEquals(verifySessionAssertion(KEY, assertion, NOW + SESSION_ASSERTION_TTL_MS), null);
});

Deno.test("an assertion signed with another key is rejected", () => {
  const assertion = signSessionAssertion("a-leaked-gateway-secret-is-not-this-key", CLAIMS, NOW);
  assertEquals(verifySessionAssertion(KEY, assertion, NOW), null);
});

Deno.test("changing the claims breaks the signature", () => {
  const assertion = signSessionAssertion(KEY, CLAIMS, NOW);
  const [, signature] = assertion.split(".");
  const forgedPayload = btoa(
    JSON.stringify({ v: 1, sid: CLAIMS.sessionId, uid: "someone-else", exp: NOW + 60_000 }),
  ).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assertEquals(verifySessionAssertion(KEY, `${forgedPayload}.${signature}`, NOW), null);
});

Deno.test("malformed assertions are rejected", () => {
  for (const value of [undefined, null, 42, "", ".", "abc", "a.b.c", "x".repeat(2000)]) {
    assertEquals(verifySessionAssertion(KEY, value, NOW), null);
  }
});

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
