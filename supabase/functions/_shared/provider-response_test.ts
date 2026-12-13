import { firstJSONObject, readLimitedText } from "./provider-response.ts";

Deno.test("finds the grade object among other literals", () => {
  const page = `<script>var a = {x: 1}; f({"other": {"n": 1}}); g({"vsetkyZnamky": [{"data": "1 (a}b)"}], "k": {"z": 2}});</script>`;
  assertEquals(firstJSONObject(page, "vsetkyZnamky")?.vsetkyZnamky.length, 1);
});

Deno.test("finds the grade object nested in a non-JSON wrapper", () => {
  const page = `init({cfg: {"vsetkyZnamky": [1, 2]}})`;
  assertEquals(firstJSONObject(page, "vsetkyZnamky")?.vsetkyZnamky, [1, 2]);
});

Deno.test("returns null when the key is absent", () => {
  assertEquals(firstJSONObject("{".repeat(500_000), "vsetkyZnamky"), null);
});

Deno.test("a page of unbalanced braces fails fast instead of rescanning", () => {
  const page = "{".repeat(300_000) + `"vsetkyZnamky"`;
  const started = performance.now();
  assertThrows(() => firstJSONObject(page, "vsetkyZnamky"), Error, "provider_page_too_complex");
  assertEquals(performance.now() - started < 2_000, true);
});

Deno.test("a page of empty objects before the key does not rescan for the key", () => {
  const page = "{}".repeat(1_000_000) + `"vsetkyZnamky"`;
  const started = performance.now();
  assertEquals(firstJSONObject(page, "vsetkyZnamky"), null);
  assertEquals(performance.now() - started < 1_000, true);
});

Deno.test("finds the grade object after many objects without the key", () => {
  const page = "{}".repeat(100_000) + `{"vsetkyZnamky": [3]}`;
  assertEquals(firstJSONObject(page, "vsetkyZnamky")?.vsetkyZnamky, [3]);
});

Deno.test("reads a body under the limit", async () => {
  assertEquals(await readLimitedText(new Response("ahoj"), 16), "ahoj");
});

Deno.test("rejects a declared oversized body", async () => {
  const response = new Response("x", { headers: { "content-length": "999999" } });
  await assertRejects(() => readLimitedText(response, 16), Error, "provider_response_too_large");
});

Deno.test("rejects a streamed oversized body", async () => {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024));
    },
  });
  await assertRejects(() => readLimitedText(new Response(stream), 4096), Error, "provider_response_too_large");
});

function assertEquals(actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`Expected ${e}, got ${a}`);
}

function assertThrows(action: () => unknown, _type: ErrorConstructor, message: string) {
  try {
    action();
  } catch (error) {
    if (error instanceof Error && error.message.includes(message)) return;
    throw error;
  }
  throw new Error(`Expected an error containing ${message}`);
}

async function assertRejects(action: () => Promise<unknown>, _type: ErrorConstructor, message: string) {
  try {
    await action();
  } catch (error) {
    if (error instanceof Error && error.message.includes(message)) return;
    throw error;
  }
  throw new Error(`Expected a rejection containing ${message}`);
}
