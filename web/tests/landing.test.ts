import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LandingScreen } from "../src/client/views/LandingScreen.tsx";
import { translate } from "../src/shared/i18n.ts";

describe("Gradey landing page", () => {
  for (const locale of ["cs", "en"] as const) {
    it(`offers sign-in, downloads, the beta guide and local previews in ${locale}`, () => {
      const html = renderToStaticMarkup(createElement(LandingScreen, { locale, onChangeLocale() {} }));
      for (const href of ["/login", "/changelog", "/assistants", "#features",
        "https://apps.apple.com/app/id6775929101", "/api/android/latest"]) {
        expect(html).toContain(`href="${href}"`);
      }
      expect(html).toContain(translate(locale, "home.title"));
      expect(html).toContain(translate(locale, "assistants.beta"));
      expect(html).toContain(`today-${locale}.webp`);
      expect(html).toContain(`marks-${locale}.webp`);
      expect(html).not.toContain("gradey://pair");
      expect(html).not.toContain("/api/auth/qr");
    });
  }
});
