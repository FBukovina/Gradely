import { timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { adminClient } from "../_shared/client.ts";

// Used only for replay protection across serverless instances. The BFF checks
// the reviewer password and seals the grant with its own separate review key.
const valid = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const answer = (ok: boolean, status = 200) =>
  Response.json({ ok }, { status, headers: { "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  const expected = Buffer.from(Deno.env.get("WEB_BFF_GATEWAY_SECRET") ?? "");
  const supplied = Buffer.from(req.headers.get("x-gradey-bff-secret") ?? "");
  if (
    expected.length < 32 || expected.length !== supplied.length ||
    !timingSafeEqual(expected, supplied)
  ) {
    return answer(false, 401);
  }
  if (req.method !== "POST") return answer(false, 405);
  const body = await req.json().catch(() => null);
  if (!valid(body?.id)) return answer(false, 400);
  const db = adminClient();
  const grants = () => db.from("gradey_mcp_review_grants");
  const now = new Date().toISOString();
  const { id, action, previous, next } = body;
  if (action === "active") {
    const { data, error } = await grants().select("grant_hash").eq(
      "grant_hash",
      id,
    )
      .eq("revoked", false).gt("expires_at", now).maybeSingle();
    return error ? answer(false, 503) : answer(!!data);
  }
  if (
    action !== "rotate" || !valid(next) ||
    !(previous === null || valid(previous))
  ) {
    return answer(false, 400);
  }
  if (previous === null) {
    await grants().delete().lt("expires_at", now);
    const { error } = await grants().insert({
      grant_hash: id,
      refresh_hash: next,
    });
    if (!error) return answer(true);
    if (error.code !== "23505") return answer(false, 503);
  } else {
    const { data, error } = await grants().update({ refresh_hash: next }).eq(
      "grant_hash",
      id,
    )
      .eq("refresh_hash", previous).eq("revoked", false).gt("expires_at", now)
      .select("grant_hash").maybeSingle();
    if (error) return answer(false, 503);
    if (data) return answer(true);
  }
  // Keep the row until expiry so a repeated code cannot recreate a revoked grant.
  const { error } = await grants().update({ revoked: true }).eq(
    "grant_hash",
    id,
  );
  return answer(false, error ? 503 : 200);
});
