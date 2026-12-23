import { useEffect, useState } from "react";
import { translate, type TranslationKey, type WebLocale } from "../../shared/i18n.ts";
import { formatAverage, simulateSubjectGrade, type PreparedGradeCalculation } from "../../shared/schoolMath.ts";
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

const screens = {
  cs: { today: todayCS, marks: marksCS, timetable: timetableCS, absence: absenceCS },
  en: { today: todayEN, marks: marksEN, timetable: timetableEN, absence: absenceEN },
};

// Maths from the demo account in the screenshots: 1- (weight 4), 2 (3) and 2 (2) average 1.78.
const demoMaths: PreparedGradeCalculation = {
  subjectID: "demo-maths",
  weightedSum: 16,
  totalWeight: 9,
  calculatedAverage: 16 / 9,
  officialAverage: null,
  resolvedWeights: {},
  excludedMarkCount: 0,
  canSimulate: true,
};

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;

function Phone({ src, alt = "", eager = false, className = "" }: {
  src: string;
  alt?: string;
  eager?: boolean;
  className?: string;
}) {
  return (
    <div className={`land-phone ${className}`.trim()}>
      <img src={src} width="1080" height="2347" alt={alt}
        {...(eager ? { fetchPriority: "high" as const } : { loading: "lazy" as const })} />
    </div>
  );
}

/** The opening of a jeans pocket. Phones slip behind it. */
function Pocket() {
  return (
    <svg className="land-pocket" viewBox="0 0 1440 420" preserveAspectRatio="none" aria-hidden="true">
      <path className="land-cloth" d="M0 384C390 384 600 350 792 214S1130 28 1440 28V421H0Z" />
      <path className="land-stitch" d="M0 401C396 401 612 366 804 230S1136 46 1440 46" />
      <path className="land-stitch" d="M0 412C402 412 621 377 813 241S1141 58 1440 58" />
    </svg>
  );
}

function Downloads({ t }: { t: T }) {
  return (
    <div className="land-downloads">
      <a className="land-cta" href="https://apps.apple.com/app/id6775929101"><Icon name="apple" size={21}/>App Store</a>
      <a className="land-cta" href="/api/android/latest" aria-label={t("login.androidLink")}>
        <Icon name="android" size={21}/>Android <small>APK</small>
      </a>
      <a className="land-cta land-plain" href="/login"><Icon name="laptop" size={20}/>{t("changelog.openWeb")}</a>
    </div>
  );
}

/** Tries a mark with the same maths the app uses. */
function MarkTrial({ locale, t }: { locale: WebLocale; t: T }) {
  const [mark, setMark] = useState("1");
  const [weight, setWeight] = useState(5);
  const average = simulateSubjectGrade(demoMaths, mark, weight)?.estimatedAverage;

  return (
    <div className="land-trial">
      <p className="land-trial-from">
        <b>{t("home.try.subject")}</b> {t("home.try.now", { average: formatAverage(demoMaths.calculatedAverage, locale) })}
      </p>
      <output className="land-average" aria-label={t("home.try.result")}>{formatAverage(average, locale)}</output>
      <div className="land-trial-controls">
        <div className="land-marks" role="group" aria-label={t("home.try.next")}>
          {["1", "2", "3", "4", "5"].map((value) => (
            <button key={value} type="button" aria-pressed={mark === value} onClick={() => setMark(value)}>{value}</button>
          ))}
        </div>
        <div className="land-weight" role="group" aria-label={t("home.try.weight")}>
          <button type="button" aria-label={t("home.try.less")} disabled={weight === 1}
            onClick={() => setWeight(weight - 1)}>−</button>
          <span aria-live="polite">{t("home.try.weight")} {weight}</span>
          <button type="button" aria-label={t("home.try.more")} disabled={weight === 10}
            onClick={() => setWeight(weight + 1)}>+</button>
        </div>
      </div>
    </div>
  );
}

export function LandingScreen({ locale, onChangeLocale }: {
  locale: WebLocale;
  onChangeLocale: (locale: WebLocale) => void;
}) {
  const t: T = (key, params = {}) => {
    const text = translate(locale, key, params, false);
    // Czech typography keeps one-letter prepositions with the next word.
    return locale === "cs" ? text.replace(/(^|\s)([ksvzouia]) /gi, "$1$2\u00a0") : text;
  };
  const screen = screens[locale];
  const help = "https://help.bukovinafilip.com/" + locale + "/articles/";
  const nextLanguage = locale === "cs" ? "en" : "cs";

  useEffect(() => {
    document.title = locale === "cs" ? "Gradey · Tvoje škola v kapse" : "Gradey · Your school in your pocket";
    document.querySelector('meta[name="description"]')?.setAttribute(
      "content", translate(locale, "home.description", {}, false),
    );
  }, [locale]);

  return (
    <div className="landing" data-testid="landing" lang={locale}>
      <div className="land-hero">
        <header className="land-head">
          <a className="land-brand" href="/" aria-label="Gradey"><GradeyWordmark width={132} height={44} /></a>
          <nav aria-label={t("home.explore")}>
            <a href="#features">{t("home.features")}</a>
            <a href="/assistants">{t("assistants.title")}</a>
            <a href="/changelog">{t("changelog.link")}</a>
          </nav>
          <button type="button" className="land-lang" onClick={() => onChangeLocale(nextLanguage)}
            aria-label={nextLanguage === "en" ? "Switch to English" : "Přepnout do češtiny"}>
            {nextLanguage.toUpperCase()}
          </button>
          <a className="land-login" href="/login">{t("home.login")}</a>
        </header>
        <div className="land-copy">
          <h1>{t("home.title")}<br/>{t("home.accent")}</h1>
          <p>{t("home.description")}</p>
          <Downloads t={t} />
        </div>
        <div className="land-pair">
          <Phone src={screen.marks} className="land-back" eager />
          <Phone src={screen.today} className="land-front" alt={t("home.preview")} eager />
        </div>
        <Pocket />
      </div>

      <main className="land-tiles" id="features">
        <section className="land-tile land-wide land-lime" aria-labelledby="land-marks">
          <h2 id="land-marks">{t("nav.marks")}</h2>
          <p>{t("home.marks")}</p>
          <MarkTrial locale={locale} t={t} />
        </section>

        <section className="land-tile land-white" aria-labelledby="land-timetable">
          <h2 id="land-timetable">{t("nav.timetable")}</h2>
          <p>{t("home.timetable")}</p>
          <Phone src={screen.timetable} alt={t("nav.timetable") + " · Gradey"} />
        </section>

        <section className="land-tile land-cyan" aria-labelledby="land-absence">
          <h2 id="land-absence">{t("nav.absence")}</h2>
          <p>{t("home.absence")}</p>
          <Phone src={screen.absence} alt={t("nav.absence") + " · Gradey"} />
        </section>

        <section className="land-tile land-wide land-green" aria-labelledby="land-ai">
          <h2 className="land-ask" id="land-ai">{t("home.prompt")}</h2>
          <p className="land-reply">{t("home.reply")}</p>
          <p className="land-ask">{t("home.prompt2")}</p>
          <p className="land-reply">{t("home.reply2")}</p>
          <div className="land-ai">
            <div className="land-assistants">
              <AssistantLogo host="chatgpt.com" verified size={36} />
              <AssistantLogo host="claude.ai" verified size={36} />
              <span>{t("assistants.beta")}</span>
            </div>
            <p>{t("home.ai")}</p>
            <a className="land-cta" href="/assistants">{t("assistants.guide")}</a>
          </div>
        </section>

        <section className="land-tile land-full land-mint" aria-labelledby="land-get">
          <h2 id="land-get">{t("home.get")}</h2>
          <Downloads t={t} />
          <div className="land-pair"><Phone src={screen.today} className="land-front" /></div>
          <Pocket />
        </section>
      </main>

      <footer className="land-bottom">
        <GradeyWordmark width={108} height={36} />
        <a href="/assistants">{t("assistants.title")}</a>
        <a href="/changelog">{t("changelog.link")}</a>
        <a href={`/privacy/${locale}`}>{t("settings.privacy.privacyPolicy")}</a>
        <a href={help + "11-terms-and-conditions"}>{t("settings.privacy.termsOfUse")}</a>
      </footer>
    </div>
  );
}
