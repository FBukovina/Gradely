import { connectionDetails } from "./web-connection.ts";

Deno.test("Only a recognized, verified connector gets an assistant identity", () => {
  for (const host of ["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"]) {
    const result = connectionDetails("connector:desktop", "AI connector", "Assistant (" + host + ")");
    if (result.connectionKind !== "connector" || result.connectorHost !== host || !result.connectorVerified) {
      throw new Error("Missing assistant identity for " + host);
    }
  }
  for (const [family, os, label, expected] of [
    ["safari:macos", "macOS", "Claude (claude.ai)", "browser"],
    ["connector:desktop", "Unverified AI connector", "Claude (claude.ai)", "connector"],
    ["connector:desktop", "AI connector", "ChatGPT (other.example)", "connector"],
    ["connector:desktop", "AI connector", "Claude", "connector"],
    ["unknown:unknown", "Desktop", "ChatGPT", "unknown"],
  ]) {
    const result = connectionDetails(family, os, label);
    if (result.connectionKind !== expected || result.connectorVerified) throw new Error(label);
  }
});
