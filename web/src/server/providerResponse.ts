/** Largest school data response (marks, timetables, EduPage pages) the server reads. */
export const MAX_PROVIDER_BODY_BYTES = 2 * 1024 * 1024;
/** Largest Bakaláři token response the server reads. */
export const MAX_PROVIDER_TOKEN_BODY_BYTES = 64 * 1024;

/**
 * Reads a school server's response without trusting its size. School URLs are
 * supplied by users, so the body is counted while it streams and the read
 * stops as soon as it passes the limit.
 */
export async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error("provider_response_too_large");
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("provider_response_too_large");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function readLimitedJSON(response: Response, maxBytes: number): Promise<unknown> {
  return JSON.parse(await readLimitedText(response, maxBytes));
}
