import type { ReactNode } from "react";
import { verifiedAssistant } from "./assistants.ts";
import claude from "./claude.svg";
import chatGPT from "./chatgpt.svg";

interface Props {
  host?: string;
  verified?: boolean;
  size: number;
  fallback?: ReactNode;
}

export function AssistantLogo({ host, verified, size, fallback = null }: Props) {
  const assistant = verifiedAssistant(host, verified);
  if (assistant?.id === "claude") {
    return <img alt="" src={claude} width={size} height={size} />;
  }
  if (assistant?.id === "chatGPT") {
    return <span aria-hidden="true" style={{
      display: "inline-block", width: size, height: size, backgroundColor: "currentColor",
      mask: `url("${chatGPT}") center / contain no-repeat`,
    }} />;
  }
  return fallback;
}
