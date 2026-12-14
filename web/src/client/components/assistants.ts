import type { LinkedWebDevice } from "../../shared/types.ts";

export const MCP_ADDRESS = "https://gradey.openside.tech/mcp";

export const assistants = [
  {
    id: "chatGPT",
    name: "ChatGPT",
    settings: "https://chatgpt.com/plugins",
    hosts: ["chatgpt.com", "chat.openai.com"],
  },
  {
    id: "claude",
    name: "Claude",
    settings: "https://claude.ai/customize/connectors",
    hosts: ["claude.ai", "claude.com"],
  },
] as const;

export type Assistant = (typeof assistants)[number];

export function verifiedAssistant(host?: string, verified?: boolean): Assistant | undefined {
  if (verified !== true) return undefined;
  return assistants.find((assistant) => assistant.hosts.some((known) => host === known));
}

// A grant in Gradey does not prove that the assistant finished OAuth.
export function hasApproval(
  assistant: Assistant,
  devices: ReadonlyArray<Pick<LinkedWebDevice, "connectionKind" | "connectorHost" | "connectorVerified" | "expiresAt">>,
  now = Date.now(),
) {
  return devices.some((device) =>
    device.connectionKind === "connector" && Date.parse(device.expiresAt) > now &&
    verifiedAssistant(device.connectorHost, device.connectorVerified)?.id === assistant.id
  );
}
