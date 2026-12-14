import { useCallback, useEffect, useState } from "react";
import { detectDefaultLocale, translate, type TranslationKey, type WebLocale } from "../../shared/i18n.ts";
import { resolveChristmasActive, type ChristmasOverride } from "../../shared/schoolMath.ts";
import { GradeyWordmark } from "../components/Primitives.tsx";

const LOCALE_PREF_KEY = "gradey.ui.locale";
const THEME_PREF_KEY = "gradey.ui.theme";
const CHRISTMAS_PREF_KEY = "gradey.ui.christmas";

function setHeadTag(selector: string, create: () => HTMLElement, attribute: string, value: string) {
  let element = document.head.querySelector<HTMLElement>(selector);
  if (!element) {
    element = create();
    document.head.appendChild(element);
  }
  element.setAttribute(attribute, value);
}

export function usePublicPage(
  pageURL: string, title: TranslationKey, description: TranslationKey,
) {
  const [locale, setLocale] = useState<WebLocale>(() => {
    const saved = localStorage.getItem(LOCALE_PREF_KEY);
    return saved === "cs" || saved === "en" ? saved : detectDefaultLocale();
  });

  const t = useCallback((key: TranslationKey) => translate(locale, key), [locale]);

  const changeLocale = (next: WebLocale) => {
    localStorage.setItem(LOCALE_PREF_KEY, next);
    setLocale(next);
  };

  // Light/dark and the Christmas colours, like App.tsx.
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const savedTheme = localStorage.getItem(THEME_PREF_KEY);
    const savedChristmas = localStorage.getItem(CHRISTMAS_PREF_KEY);
    const christmas: ChristmasOverride =
      savedChristmas === "on" || savedChristmas === "off" ? savedChristmas : "auto";
    const apply = () => {
      const root = document.documentElement;
      const theme = savedTheme === "light" || savedTheme === "dark" ? savedTheme : media.matches ? "dark" : "light";
      const isChristmas = resolveChristmasActive(christmas);
      root.setAttribute("data-theme", theme);
      root.setAttribute("data-christmas", isChristmas ? "true" : "false");
      root.lang = locale;
      document
        .querySelector<HTMLLinkElement>("link#gradey-favicon")
        ?.setAttribute("href", isChristmas ? "/brand/icon-christmas.png" : "/brand/icon-standard.png");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [locale]);

  useEffect(() => {
    document.title = `${t(title)} · Gradey`;
    setHeadTag('meta[name="description"]', () => {
      const meta = document.createElement("meta");
      meta.setAttribute("name", "description");
      return meta;
    }, "content", t(description));
    setHeadTag('link[rel="canonical"]', () => {
      const link = document.createElement("link");
      link.setAttribute("rel", "canonical");
      return link;
    }, "href", pageURL);
  }, [t, title, description, pageURL]);

  const header = (
    <header className="auth-topbar">
      <a href="/" className="changelog-home" aria-label="Gradey">
        <GradeyWordmark width={118} height={32} />
      </a>
      <div className="segmented-control" role="group" aria-label="Language">
        <button type="button" className="segmented-btn" data-active={locale === "en"} onClick={() => changeLocale("en")}>
          EN
        </button>
        <button type="button" className="segmented-btn" data-active={locale === "cs"} onClick={() => changeLocale("cs")}>
          CS
        </button>
      </div>
    </header>
  );
  return { locale, t, header };
}
