import { describe, expect, it } from "vitest";
import { privacyPage } from "../scripts/privacy.ts";

describe("Public privacy pages", () => {
  it.each(["cs", "en"] as const)("publishes the complete %s policy without requiring JavaScript", lang => {
    const html = privacyPage(lang);
    expect(html).toContain(`<html lang="${lang}">`);
    for (const id of ["assistants", "children", "retention", "contact"]) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    for (const term of ["ChatGPT", "OpenAI", "Anthropic", "MCP", "13", "18", "30", "14", "filip@openside.tech"]) {
      expect(html).toContain(term);
    }
    expect(html).not.toMatch(/<script|Azure OpenAI|help\.bukovinafilip\.com\/\w+\/articles\/10-/i);
  });
});
