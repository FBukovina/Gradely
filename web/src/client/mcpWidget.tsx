import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { detectDefaultLocale, translate, type TranslationKey, type WebLocale } from "../shared/i18n.ts";
import { formatAverage } from "../shared/schoolMath.ts";
import type { AbsenceSubjectRiskRow } from "../shared/schoolMath.ts";
import type { LessonChangeKind } from "../shared/types.ts";
import "./mcpWidget.css";

type Grade = { id: string; name: string; average: number | null; markCount: number };
type Day = { date: string; dayOfWeek: number; dayDescription: string; lessons: {
  subject: string | null; begin: string; end: string; room: string | null; change: LessonChangeKind;
}[] };
type Result = { locale?: WebLocale; fetchedAt: string; demo: boolean } & (
  | { view: "show_grades"; overallAverage: number | null; subjects: Grade[] }
  | { view: "show_timetable"; weekStart: string; days: Day[] }
  | { view: "absence_risk"; subjects: AbsenceSubjectRiskRow[] }
  | { view: "simulate_grade"; subject: string; mark: string; weight: number; baselineAverage: number | null; estimatedAverage: number }
);

function Widget() {
  const [locale, setLocale] = useState(detectDefaultLocale);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const bridge = new App({ name: "Gradey", version: "1.0.0" }, {});
    const updateContext = (host?: { locale?: string; theme?: string }) => {
      if (host?.locale) setLocale(host.locale.toLowerCase().startsWith("cs") ? "cs" : "en");
      if (host?.theme) document.documentElement.dataset.theme = host.theme;
    };
    bridge.onhostcontextchanged = updateContext;
    bridge.ontoolresult = (value) => {
      if (value.isError) {
        setError(value.content.find((item) => item.type === "text")?.text ?? "");
        setResult(undefined);
      } else {
        setError(undefined);
        setResult(value.structuredContent as Result | undefined);
      }
    };
    void bridge.connect().then(() => updateContext(bridge.getHostContext())).catch(() => setError(""));
    return () => { void bridge.close(); };
  }, []);

  const lang = result?.locale ?? locale;
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(lang, key, params);
  const cs = lang === "cs";
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const avg = (value: number | null) => formatAverage(value, lang);
  const count = (value: number) => new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value);
  const date = (value: string) => new Intl.DateTimeFormat(lang, { timeZone: "Europe/Prague", dateStyle: "medium" }).format(new Date(value));

  return <main>
    <header><strong>Gradey</strong><span>{cs ? "Neoficiální školní klient" : "Unofficial school client"}</span></header>
    {error !== undefined && <p role="alert">{error || (cs ? "Výsledek není dostupný." : "The result is unavailable.")}</p>}
    {!result && error === undefined && <p role="status">{t("status.loading")}</p>}
    {result?.demo && <p className="pill">{cs ? "Ukázková škola" : "Demo school"}</p>}
    {result?.view === "show_grades" && <>
      <h1>{t("nav.marks")}</h1>
      <p>{t("marks.studyAverage")}: <strong>{avg(result.overallAverage)}</strong></p>
      {result.subjects.length ? <ul>{result.subjects.map((row) =>
        <li key={row.id}><strong>{row.name}</strong><span>{avg(row.average)} · {row.markCount} {t("nav.marks").toLowerCase()}</span></li>)}
      </ul> : <p>{t("marks.empty.title")}</p>}
    </>}
    {result?.view === "show_timetable" && <>
      <h1>{t("nav.timetable")} · {date(result.weekStart)}</h1>
      {result.days.length ? result.days.map((day) => <section key={day.date ?? day.dayOfWeek}>
        <h2>{day.date ? date(day.date) : day.dayDescription}</h2>
        {day.lessons.length ? <ul>{day.lessons.map((lesson, index) =>
          <li key={index}><strong>{lesson.subject ?? "—"}</strong><span>{lesson.begin}–{lesson.end} {lesson.room}
            {lesson.change !== "none" && <small>{t(`timetable.change.${lesson.change}`)}</small>}
          </span></li>)}</ul> : <p>{day.dayDescription || t("timetable.dayOff")}</p>}
      </section>) : <p>{t("timetable.empty.title")}</p>}
    </>}
    {result?.view === "absence_risk" && <>
      <h1>{t("nav.absence")}</h1>
      {result.subjects.length ? <ul>{result.subjects.map((row) =>
        <li key={row.id}><div><strong>{row.subjectName}</strong><small>{t("absence.missedOfTotal", { missed: row.missedLessons, total: row.totalLessons })}</small></div>
          <span>{count(row.percentage)} %
            <small>{row.threshold === null ? t("absence.noThreshold") : t("absence.limit", { limit: count(row.threshold) })}</small>
            {row.missesUntilLimit !== null && <small>{t("absence.untilLimit", { count: row.missesUntilLimit })}</small>}
          </span></li>)}</ul> : <p>{t("absence.empty.subjects")}</p>}
    </>}
    {result?.view === "simulate_grade" && <>
      <h1>{t("marks.simulator.title")}</h1>
      <p><strong>{result.subject}</strong> · {result.mark} · {t("marks.detail.weight", { weight: result.weight })}</p>
      <p className="estimate">{avg(result.baselineAverage)} → {avg(result.estimatedAverage)}</p>
      <p>{t("marks.simulator.readOnlyHint")}</p>
    </>}
    {result && <footer>{cs ? "Načteno" : "Fetched"}: <time dateTime={result.fetchedAt}>{
      new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Prague" }).format(new Date(result.fetchedAt))
    }</time></footer>}
  </main>;
}

createRoot(document.getElementById("gradey-widget")!).render(<Widget />);
