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

/**
 * Finds the first balanced `{...}` in a page that parses as JSON and has
 * `containingKey`. EduPage pages hold several object literals.
 *
 * The scan has a fixed work budget, far above what a real page needs: a page
 * built to make every `{` rescan to the end of the text fails instead of
 * spinning until the worker is killed.
 */
const SCAN_BUDGET = 100_000_000;

export function firstJSONObject(text: string, containingKey: string): Record<string, any> | null {
  const needle = `"${containingKey}"`;
  if (!text.includes(needle)) return null;

  const budget = { remaining: SCAN_BUDGET };
  let keyIndex = text.indexOf(needle);
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf("{", index);
    if (start === -1) return null;
    const end = balancedObjectEnd(text, start, budget);
    if (end === -1) {
      // Nothing closes this brace; an object starting inside it may still.
      index = start + 1;
      continue;
    }
    // The key position only moves forward, so all key searches together read
    // the text once instead of once per object.
    if (keyIndex < start) {
      keyIndex = text.indexOf(needle, start);
      if (keyIndex === -1) return null;
    }
    if (keyIndex > end) {
      // The key is not in this object, so it is in none of its children either.
      index = end + 1;
      continue;
    }
    budget.remaining -= end + 1 - start;
    if (budget.remaining < 0) throw new Error("provider_page_too_complex");
    try {
      const object = JSON.parse(text.slice(start, end + 1));
      if (object?.[containingKey] != null) return object;
    } catch {
      // Not JSON (a script literal, say). Keep scanning inside it.
    }
    index = start + 1;
  }
  return null;
}

function balancedObjectEnd(text: string, start: number, budget: { remaining: number }) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    budget.remaining -= 1;
    if (budget.remaining < 0) throw new Error("provider_page_too_complex");
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
    } else if (character === '"') {
      inString = true;
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}
