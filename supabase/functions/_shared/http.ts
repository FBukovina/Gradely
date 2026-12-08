export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-gradey-provider-session, x-gradey-ai-consent",
};

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function handleOptions(req: Request) {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  return null;
}

export function errorResponse(error: unknown, fallback = "Request failed") {
  if (error instanceof Response) return error;
  const message = error instanceof Error ? error.message : fallback;
  return json({ error: message }, 400);
}

/** Compares two secrets without leaking, through timing, how much of a guess matched. */
export function secretsMatch(provided: string | null | undefined, expected: string | null | undefined) {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  let difference = a.length ^ b.length;
  for (let index = 0; index < b.length; index += 1) {
    difference |= (a[index % Math.max(1, a.length)] ?? 0) ^ b[index];
  }
  return difference === 0;
}
