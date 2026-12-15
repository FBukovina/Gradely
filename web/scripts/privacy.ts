import { readFileSync } from "node:fs";
import { marked } from "marked";
import type { Plugin } from "vite";

// Serve the same reviewed documents in development and in the static deployment.
// The Markdown files contain public first-party text and no user input.
export function privacyPage(lang: "cs" | "en"): string {
  const md = readFileSync(new URL(`../../Docs/PrivacyPolicy.${lang}.md`, import.meta.url), "utf8");
  const cs = lang === "cs";
  const title = cs ? "Zásady ochrany soukromí" : "Privacy Policy";
  const other = cs ? "en" : "cs";
  const content = marked.parse(md, { async: false })
    .replace('<h3>3.5 ', '<h3 id="assistants">3.5 ')
    .replace('<h2>7. ', '<h2 id="retention">7. ')
    .replace('<h2>8. ', '<h2 id="children">8. ')
    .replace('<h2>12. ', '<h2 id="contact">12. ');
  return `<!doctype html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${title} · Gradey</title>
<link rel="icon" href="/brand/icon-standard.png">
<link rel="canonical" href="https://gradey.openside.tech/privacy/${lang}">
<link rel="alternate" hreflang="${other}" href="https://gradey.openside.tech/privacy/${other}">
<style>
:root{color-scheme:light dark;--ink:#112c25;--canvas:#fbfdfc;--accent:#006951;--rule:#dceae5}
@media(prefers-color-scheme:dark){:root{--ink:#e5f3ef;--canvas:#071713;--accent:#61e4c4;--rule:#26453c}}
*{box-sizing:border-box}body{background:var(--canvas);color:var(--ink);font:17px/1.65 system-ui,sans-serif;max-width:52rem;margin:auto;padding:1.5rem clamp(1.25rem,4vw,3rem) 5rem;overflow-wrap:anywhere}
header,header a,nav{display:flex;align-items:center;gap:.8rem;flex-wrap:wrap}
header{justify-content:space-between;border-bottom:1px solid var(--rule);padding-bottom:1.4rem}
header a:first-child{font-size:1.35rem;letter-spacing:-.045em;text-decoration:none;color:inherit;font-weight:700}
nav{font-size:.9rem;gap:.45rem 1.2rem;margin:1.3rem 0 3rem}
img{border-radius:.6rem}a{color:var(--accent);text-underline-offset:.2em}
h1,h2,h3{line-height:1.2;text-wrap:balance;letter-spacing:-.028em;scroll-margin-top:2rem}
h1{font-size:clamp(2rem,6vw,3.25rem);margin-bottom:1rem}
h2{margin-top:2.5rem;padding-top:1.5rem;border-top:1px solid var(--rule)}
h3{margin-top:2rem}ul{padding-left:1.35rem}li+li{margin-top:.5rem}
</style></head><body>
<header><a href="/"><img src="/brand/icon-standard.png" width="38" height="38" alt="">Gradey</a>
<a href="/privacy/${other}" hreflang="${other}" lang="${other}">${cs ? "English" : "Česky"}</a></header>
<nav aria-label="${cs ? "Obsah" : "Contents"}">
<a href="#assistants">${cs ? "ChatGPT a další asistenti" : "ChatGPT and other assistants"}</a>
<a href="#retention">${cs ? "Uchovávání" : "Retention"}</a>
<a href="#children">${cs ? "Věk a přístup" : "Age and access"}</a>
<a href="#contact">${cs ? "Kontakt" : "Contact"}</a></nav>
<main>${content}</main></body></html>`;
}

export function privacyPages(): Plugin {
  return {
    name: "gradey-privacy",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const lang = /^\/privacy\/(cs|en)\/?$/.exec(req.url?.split("?")[0] ?? "")?.[1];
        if (lang !== "en" && lang !== "cs") return next();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(privacyPage(lang));
      });
    },
    generateBundle() {
      for (const lang of ["cs", "en"] as const) {
        this.emitFile({ type: "asset", fileName: `privacy/${lang}.html`, source: privacyPage(lang) });
      }
    },
  };
}
