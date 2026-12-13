import { describe, expect, it } from "vitest";
import { readLimitedText } from "../src/server/providerResponse.ts";

function endlessStream() {
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(1024).fill(0x7b));
    },
  });
  return { stream, pulls: () => pulls };
}

describe("readLimitedText", () => {
  it("returns a body within the limit", async () => {
    expect(await readLimitedText(new Response("ahoj"), 16)).toBe("ahoj");
  });

  it("rejects a declared length over the limit without reading the body", async () => {
    const response = new Response("x".repeat(64), { headers: { "content-length": "64" } });
    await expect(readLimitedText(response, 16)).rejects.toThrow("provider_response_too_large");
  });

  it("stops reading an endless stream once it passes the limit", async () => {
    const endless = endlessStream();
    await expect(readLimitedText(new Response(endless.stream), 8 * 1024)).rejects.toThrow(
      "provider_response_too_large",
    );
    expect(endless.pulls()).toBeLessThan(20);
  });
});
