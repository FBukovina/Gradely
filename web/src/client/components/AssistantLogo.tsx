import type { ReactNode } from "react";
import claude from "./claude.svg";
import chatGPT from "./chatgpt.svg";

interface Props {
  host?: string;
  verified?: boolean;
  size: number;
  fallback?: ReactNode;
}

export function AssistantLogo({ host, verified, size, fallback = null }: Props) {
  if (!verified) return fallback;
  if (host === "claude.ai" || host === "claude.com") {
    return <img alt="" src={claude} width={size} height={size} />;
  }
  if (host === "chatgpt.com" || host === "chat.openai.com") {
    return <span aria-hidden="true" style={{
      display: "inline-block", width: size, height: size, backgroundColor: "currentColor",
      mask: `url("${chatGPT}") center / contain no-repeat`,
    }} />;
  }
  return fallback;
}
