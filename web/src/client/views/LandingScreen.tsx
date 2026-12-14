import { useEffect, useState } from "react";
import { translate, type TranslationKey, type WebLocale } from "../../shared/i18n.ts";
import { AssistantLogo } from "../components/AssistantLogo.tsx";
import { GradeyWordmark, Icon } from "../components/Primitives.tsx";
import todayCS from "../screens/today-cs.webp";
import todayEN from "../screens/today-en.webp";
import marksCS from "../screens/marks-cs.webp";
import marksEN from "../screens/marks-en.webp";
import timetableCS from "../screens/timetable-cs.webp";
import timetableEN from "../screens/timetable-en.webp";
import absenceCS from "../screens/absence-cs.webp";
import absenceEN from "../screens/absence-en.webp";
import "../../styles/landing.css";

const tour = [
  { title: "nav.marks", body: "home.marks", icon: "analytics-01", cs: marksCS, en: marksEN },
  { title: "nav.timetable", body: "home.timetable", icon: "calendar-03", cs: timetableCS, en: timetableEN },
  { title: "nav.absence", body: "home.absence", icon: "calendar-remove-02", cs: absenceCS, en: absenceEN },
] as const;

export function LandingScreen({ locale, onChangeLocale }: {
  locale: WebLocale;
  onChangeLocale: (locale: WebLocale) => void;
}) {
  const [selected, setSelected] = useState<(typeof tour)[number]>(tour[0]);
  const t = (key: TranslationKey) => translate(locale, key, {}, false);
  const help = "https://help.bukovinafilip.com/" + locale + "/articles/";
  const nextLanguage = locale === "cs" ? "en" : "cs";

  useEffect(() => {
    document.title = locale === "cs" ? "Gradey · Tvoje škola v kapse" : "Gradey · Your school in your pocket";
    document.querySelector('meta[name="description"]')?.setAttribute(
      "content", translate(locale, "home.description", {}, false),
    );
  }, [locale]);

  return (
    <div className="landing" data-testid="landing">
      <header className="land-head land-width">
        <a className="land-brand" href="/" aria-label="Gradey"><GradeyWordmark width={134} height={36} /></a>
        <nav aria-label={t("home.explore")}>
          <a href="#features">{t("home.features")}</a>
          <a href="/assistants">{t("assistants.title")}</a>
          <a href="/changelog">{t("changelog.link")}</a>
        </nav>
        <div className="land-head-actions">
          <button type="button" className="land-lang" onClick={() => onChangeLocale(nextLanguage)}
            aria-label={nextLanguage === "en" ? "Switch to English" : "Přepnout do češtiny"}>
            {nextLanguage.toUpperCase()}
          </button>
          <a className="land-login" href="/login">{t("home.login")}<Icon name="arrow-up-right-01" size={18}/></a>
        </div>
      </header>
      <main>
        <section className="land-hero">
          <svg className="land-waves" aria-hidden="true" viewBox="0 0 1500 810" preserveAspectRatio="none">
            <defs>
              <linearGradient id="tide" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor="#0cecb8" stopOpacity="0" />
                <stop offset=".43" stopColor="#0cecb8" stopOpacity=".17" />
                <stop offset=".73" stopColor="#77ffdc" stopOpacity=".74" />
                <stop offset="1" stopColor="#4dd8fe" stopOpacity=".23" />
              </linearGradient>
            </defs>
            <g stroke="url(#tide)" fill="none" strokeWidth="1">
              {Array.from({ length: 38 }, (_, i) => (
                <path key={i} d={`M-50 ${610 + i * 6} C480 ${905 - i * 4}, 595 ${664 + i * 11}, 935 ${370 + i * 4} S1290 ${88 + i * 13}, 1550 ${198 + i * 7}`} />
              ))}
            </g>
          </svg>
          <div className="land-width land-hero-grid">
            <div className="land-copy">
              <h1>{t("home.title")}<br/><span>{t("home.accent")}</span></h1>
              <p>{t("home.description")}</p>
              <div className="land-downloads">
                <a className="land-cta" href="https://apps.apple.com/app/id6775929101">
                  <Icon name="apple" size={22}/>App Store
                </a>
                <a className="land-cta land-secondary" href="/api/android/latest" aria-label={t("login.androidLink")}>
                  <Icon name="android" size={22}/>Android<span>APK</span>
                </a>
              </div>
              <a className="land-web" href="/login"><Icon name="laptop" size={19}/>{t("changelog.openWeb")}<Icon name="arrow-right-01" size={15}/></a>
            </div>
            <div className="land-device">
              <div className="land-phone">
                <img src={locale === "cs" ? todayCS : todayEN} width="720" height="1564"
                  fetchPriority="high" alt={t("home.preview")}/>
              </div>
            </div>
          </div>
        </section>

        <section className="land-width land-tour" id="features" aria-label={t("home.features")}>
          <div className="land-tour-copy">
            <h2>{t("home.explore")}</h2>
            <div className="land-switcher">
              {tour.map((item) => (
                <button key={item.title} type="button" aria-pressed={selected === item}
                  aria-controls="feature-preview" onClick={() => setSelected(item)}>
                  <Icon name={item.icon} size={24}/>
                  <span>{t(item.title)}{selected === item && <small>{t(item.body)}</small>}</span>
                  <Icon name={selected === item ? "tick-02" : "arrow-right-01"} size={19}/>
                </button>
              ))}
            </div>
          </div>
          <div className="land-feature" id="feature-preview" aria-live="polite">
            <div className="land-phone">
              <img key={selected.title} src={selected[locale]} width="720" height="1564"
                alt={t(selected.title) + " · Gradey"} loading="lazy"/>
            </div>
          </div>
        </section>

        <section className="land-width land-ai">
          <div className="land-assistants">
            <AssistantLogo host="chatgpt.com" verified size={40} />
            <AssistantLogo host="claude.ai" verified size={42} />
            <span>{t("assistants.beta")}</span>
          </div>
          <h2>{t("home.prompt")}</h2>
          <p>{t("home.ai")}</p>
          <a className="land-web" href="/assistants">{t("assistants.guide")}<Icon name="arrow-right-01" size={18}/></a>
        </section>
      </main>
      <footer className="land-width land-bottom">
        <GradeyWordmark width={98} height={27} />
        <a href="/changelog">{t("changelog.link")}</a>
        <a href={help + "10-privacy-policy"}>{t("settings.privacy.privacyPolicy")}</a>
        <a href={help + "11-terms-and-conditions"}>{t("settings.privacy.termsOfUse")}</a>
      </footer>
    </div>
  );
}
