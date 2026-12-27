import { describe, expect, it } from "vitest";
import { assistants, hasApproval, MCP_ADDRESS, verifiedAssistant } from "../src/client/components/assistants.ts";
import { RELEASES, releaseAnchor } from "../src/client/changelog.ts";
import { translate } from "../src/shared/i18n.ts";

describe("Assistant setup", () => {
  const grant = {
    connectionKind: "connector" as const,
    connectorHost: "chatgpt.com",
    connectorVerified: true,
    expiresAt: "2026-12-15T00:00:00Z",
  };
  const now = Date.parse("2026-12-14T00:00:00Z");
  const [chatGPT, claude] = assistants;

  it("uses the public MCP URL and only known provider pages", () => {
    expect(MCP_ADDRESS).toBe("https://gradey.openside.tech/mcp");
    expect(chatGPT.settings).toBe("https://chatgpt.com/plugins");
    expect(claude.settings).toBe("https://claude.ai/customize/connectors");
  });

  it("matches a verified redirect host without trusting the display name", () => {
    for (const assistant of assistants) {
      for (const host of assistant.hosts) {
        expect(verifiedAssistant(host, true)).toEqual(assistant);
        expect(verifiedAssistant(host, false)).toBeUndefined();
        expect(verifiedAssistant(host)).toBeUndefined();
        expect(verifiedAssistant(host + ".example.org", true)).toBeUndefined();
      }
    }
  });

  it("restricts approvals to the right assistant and unexpired connector grants", () => {
    expect(hasApproval(chatGPT, [grant], now)).toBe(true);
    expect(hasApproval(claude, [grant], now)).toBe(false);
    expect(hasApproval(chatGPT, [grant], Date.parse(grant.expiresAt))).toBe(false);
    expect(hasApproval(chatGPT, [{ ...grant, expiresAt: "?" }], now)).toBe(false);
    expect(hasApproval(chatGPT, [{ ...grant, connectionKind: "browser" }], now)).toBe(false);
    expect(hasApproval(chatGPT, [{ ...grant, connectorVerified: false }], now)).toBe(false);
  });

  it("warns before every approval and says what connecting Gemini means", () => {
    for (const locale of ["en", "cs"] as const) {
      expect(translate(locale, "connect.startedByYou")).toMatch(locale === "cs" ? /sám spustil.*zruš/ : /started it yourself.*cancel/);
      expect(translate(locale, "connect.gemini")).toMatch(/Google.*18.*Gemini/);
    }
  });

  it("explains the ChatGPT age restriction and keeps the iPhone approval requirement", () => {
    const entry = RELEASES.find((release) => releaseAnchor(release) === "web-2026-12-14");
    expect(entry?.kind).toBe("web");
    expect(entry?.version).toBeUndefined();
    expect(entry?.assistantGuide).toBe(true);
    for (const locale of ["en", "cs"] as const) {
      const requirement = translate(locale, "assistants.requirement");
      expect(requirement).toMatch(/ChatGPT.*13/);
      expect(translate(locale, "connect.age.user")).toContain("13");
      expect(translate(locale, "connect.age.student")).toContain("13");
      expect(requirement).toContain(locale === "cs" ? "iPhonu" : "iPhone");
      expect(requirement).toContain("MCP");
      for (const text of [requirement, translate(locale, "home.ai"), translate(locale, "connect.notAvailable.body"), entry?.note?.[locale]]) {
        expect(text).not.toMatch(/2\.11|TestFlight|interní bet|internal beta/i);
      }
      expect(translate(locale, "connect.step1")).not.toMatch(/older versions|starší verzi/);
      expect(translate(locale, "login.step2")).toMatch(/older versions|starší verzi/);
    }
  });
});
