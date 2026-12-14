import { AssistantGuide } from "../components/AssistantGuide.tsx";
import { Icon } from "../components/Primitives.tsx";
import { usePublicPage } from "./usePublicPage.tsx";

// A public guide only. OAuth starts in the assistant and returns to /connect.
export function AssistantsScreen() {
  const { locale, t, header } = usePublicPage(
    "https://gradey.openside.tech/assistants", "assistants.title", "assistants.description",
  );
  return (
    <div className="aurora-canvas changelog-shell">
      {header}
      <main className="assistant-main">
        <div className="assistant-intro">
          <span className="assistant-beta">{t("assistants.beta")}</span>
          <h1 className="connect-heading">{t("assistants.title")}</h1>
          <p className="connect-subheading">{t("assistants.description")}</p>
          <p className="assistant-requirement">{t("assistants.requirement")}</p>
          <a className="plain-brand-link" href="/login">
            <Icon name="arrow-left-01" size={15} />
            {t("changelog.openWeb")}
          </a>
        </div>
        <AssistantGuide locale={locale} />
      </main>
    </div>
  );
}
