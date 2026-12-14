import { useEffect } from "react";
import { translate, type WebLocale } from "../../shared/i18n.ts";
import { Icon } from "../components/Primitives.tsx";
import { usePublicPage } from "./usePublicPage.tsx";
import { RELEASES, releaseAnchor, type ChangelogPlatform, type ChangelogRelease } from "../changelog.ts";

// Every Gradey update at /changelog. Public, no sign-in: it only reads the
// saved language, theme and Christmas choice so it looks like the rest of
// Gradey for Web.

const PAGE_URL = "https://gradey.openside.tech/changelog";
const APP_STORE_URL = "https://apps.apple.com/app/id6775929101";
const GITHUB_RELEASES_URL = "https://github.com/FBukovina/Gradely/releases";

const PLATFORM_NAMES: Record<ChangelogPlatform, string> = {
  iphone: "iPhone",
  ipad: "iPad",
  watch: "Apple Watch",
  mac: "Mac",
  web: "Web",
};

function formatReleaseDate(iso: string, locale: WebLocale): string {
  const [year = 0, month = 1, day = 1] = iso.split("-").map(Number);
  if (locale === "cs") return `${day}. ${month}. ${year}`;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function ChangelogScreen() {
  const { locale, t, header } = usePublicPage(PAGE_URL, "changelog.link", "changelog.subtitle");

  // The release in the address (/changelog#2.10) exists only after the first render.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <div className="aurora-canvas changelog-shell">
      {header}

      <main className="changelog-main">
        <div className="changelog-hero">
          <h1 className="connect-heading">{t("changelog.title")}</h1>
          <p className="connect-subheading">{t("changelog.subtitle")}</p>
        </div>

        <ol className="changelog-list">
          {RELEASES.map((release) => (
            <ReleaseEntry key={releaseAnchor(release)} release={release} locale={locale} webLabel={t("changelog.web")} />
          ))}
        </ol>
      </main>

      <footer className="changelog-footer">
        <div className="auth-links">
          <a className="plain-brand-link" href="/login">
            <Icon name="laptop" size={15} />
            <span>{t("changelog.openWeb")}</span>
            <Icon name="arrow-right-01" size={13} />
          </a>
          <a className="plain-brand-link" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
            <Icon name="app-store" size={15} />
            <span>{t("changelog.appStore")}</span>
            <Icon name="arrow-up-right-01" size={13} />
          </a>
          <a className="plain-brand-link" href={GITHUB_RELEASES_URL} target="_blank" rel="noopener noreferrer">
            <Icon name="github-01" size={15} />
            <span>{t("changelog.github")}</span>
            <Icon name="arrow-up-right-01" size={13} />
          </a>
        </div>
      </footer>
    </div>
  );
}

function ReleaseEntry({
  release,
  locale,
  webLabel,
}: {
  release: ChangelogRelease;
  locale: WebLocale;
  webLabel: string;
}) {
  const anchor = releaseAnchor(release);
  return (
    <li className="changelog-entry" id={anchor}>
      <div className="changelog-meta">
        <a className="changelog-version tabular" href={`#${anchor}`}>
          {release.version ?? webLabel}
        </a>
        <time className="changelog-date tabular" dateTime={release.date}>
          {formatReleaseDate(release.date, locale)}
        </time>
        {release.kind === "app" && (
          <div className="changelog-platforms">
            {release.platforms.map((platform) => PLATFORM_NAMES[platform]).join(" · ")}
          </div>
        )}
      </div>

      <div className="changelog-body">
        <h2 className="changelog-summary">{release.summary[locale]}</h2>
        {release.note && <p className="changelog-note">{release.note[locale]}</p>}
        <ul className="changelog-items">
          {release.items.map((item, index) => (
            <li key={index} className="changelog-item">
              {item.title && (
                <div className="changelog-item-title">
                  {item.title[locale]}
                  {item.only && (
                    <span className="changelog-tag">
                      {item.only.map((platform) => PLATFORM_NAMES[platform]).join(", ")}
                    </span>
                  )}
                </div>
              )}
              <p className="changelog-item-body">{item.body[locale]}</p>
            </li>
          ))}
        </ul>
        {release.assistantGuide && (
          <a className="plain-brand-link assistant-help" href="/assistants">
            {translate(locale, "assistants.guide")}
            <Icon name="arrow-right-01" size={15} />
          </a>
        )}
      </div>
    </li>
  );
}
