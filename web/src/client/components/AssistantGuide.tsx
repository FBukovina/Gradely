import { useEffect, useRef, useState } from "react";
import { translate, type WebLocale } from "../../shared/i18n.ts";
import type { LinkedWebDevice } from "../../shared/types.ts";
import { AssistantLogo } from "./AssistantLogo.tsx";
import { Icon } from "./Primitives.tsx";
import { assistants, hasApproval, MCP_ADDRESS, type Assistant } from "./assistants.ts";

interface GuideProps {
  locale: WebLocale;
  devices?: LinkedWebDevice[];
}

export function AssistantGuide({ locale, devices = [] }: GuideProps) {
  const [selected, setSelected] = useState<Assistant>(assistants[0]);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const copied = copyState === "copied";
  const address = useRef<HTMLInputElement>(null);
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key, {}, false);

  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(MCP_ADDRESS);
      setCopyState("copied");
    } catch {
      address.current?.focus();
      address.current?.select();
      setCopyState("manual");
    }
  }

  return (
    <div className="assistant-guide" data-testid="assistant-guide">
      <div className="assistant-options" role="group" aria-label={t("assistants.title")}>
        {assistants.map((assistant) => (
          <button
            key={assistant.id}
            type="button"
            aria-pressed={selected.id === assistant.id}
            onClick={() => setSelected(assistant)}
          >
            <AssistantLogo host={assistant.hosts[0]} verified size={24} />
            <span>{assistant.name}</span>
            {hasApproval(assistant, devices) && (
              <span className="assistant-approved">{t("assistants.approved")}</span>
            )}
          </button>
        ))}
      </div>
      <ol className="assistant-steps">
        <li>
          <div>
            <h3>{t("assistants.copyStep")}</h3>
            <div className="assistant-address">
              <input ref={address} readOnly aria-label={t("assistants.address")} value={MCP_ADDRESS}
                spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" onClick={() => void copyAddress()}>
                <Icon name={copied ? "tick-02" : "link-04"} size={16} />
                <span aria-live="polite">{t(copied ? "assistants.copied" : "assistants.copy")}</span>
              </button>
            </div>
            {copyState === "manual" && <p role="status">{t("assistants.manual")}</p>}
          </div>
        </li>
        <li>
          <div>
            <h3>
              <a href={selected.settings} target="_blank" rel="noopener noreferrer">
                {t(selected.id === "chatGPT" ? "assistants.chatGPT.link" : "assistants.claude.link")}
                <Icon name="arrow-up-right-01" size={16} />
              </a>
            </h3>
            <p>{t(selected.id === "chatGPT" ? "assistants.chatGPT.setup" : "assistants.claude.setup")}</p>
            {selected.id === "chatGPT" && <p><a href={`/privacy/${locale}#children`} target="_blank" rel="noreferrer">{t("connect.age.title")}</a></p>}
          </div>
        </li>
        <li>
          <div>
            <h3>{t("assistants.approve")}</h3>
            <p>{t("assistants.approveBody")}</p>
            <p className="assistant-hosts">{translate(locale, "assistants.verify", {
              first: selected.hosts[0], second: selected.hosts[1],
            }, false)}</p>
          </div>
        </li>
      </ol>
      <div className="assistant-privacy">
        <Icon name="security-lock" size={17} />
        <span>{t("assistants.privacy")}</span>
      </div>
    </div>
  );
}
