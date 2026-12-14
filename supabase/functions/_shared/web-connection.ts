// The connector service records the redirect host and verification result
// when it creates a challenge. Never infer a brand from the display name.
const assistantHosts = new Set(["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"]);

export function connectionDetails(family: string | null, osName: string, label: string) {
  if (family !== "connector:desktop") {
    return { connectionKind: family && family !== "unknown:unknown" ? "browser" : "unknown" };
  }
  const host = /\(([^()\s]+)\)$/.exec(label ?? "")?.[1] ?? "";
  return {
    connectionKind: "connector",
    connectorHost: host,
    connectorVerified: osName === "AI connector" && assistantHosts.has(host),
  };
}
