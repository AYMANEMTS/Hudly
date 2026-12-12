import { afterEach, describe, expect, it } from "vitest";
import { UI_LANG_IDS } from "../../shared/protocol.ts";
import { loadUiLang, setUiLang } from "../src/config.ts";
import { ALL_MESSAGES, m, messageLang, setMessageLang } from "../src/messages.ts";
import { PC_TOOLS } from "../src/tools/pc.ts";
import { unreachableReason } from "../src/health.ts";
import { describe as describeError } from "../src/providers/openai-compatible.ts";

afterEach(() => setMessageLang("en"));

describe("core messages", () => {
  it("has every message in every app language", () => {
    const keys = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v).map((s) => `${k}.${s}`) : [k]));
    const reference = keys(ALL_MESSAGES.en).sort();
    for (const lang of UI_LANG_IDS) expect(keys(ALL_MESSAGES[lang]).sort()).toEqual(reference);
  });

  it("follows the app language and ignores unknown ones", () => {
    setMessageLang("fr");
    expect(m().stopped).toBe("Arrêté.");
    setMessageLang("darija");
    expect(messageLang()).toBe("fr");
    setMessageLang("ar");
    expect(m().noAi).toMatch(/[؀-ۿ]/);
  });

  it("translates tool status lines", () => {
    const openApps = PC_TOOLS.find((t) => t.name === "list_apps")!;
    setMessageLang("fr");
    expect(openApps.label({})).toBe("Vérification des applications ouvertes");
    setMessageLang("en");
    expect(openApps.label({})).toBe("Checking open apps");
  });

  it("translates why a server can't be reached", () => {
    setMessageLang("fr");
    expect(unreachableReason({ cause: { code: "ECONNREFUSED" } }, false)).toBe("Pas lancé (connexion refusée).");
    expect(describeError(new Error("boom"), { baseUrl: "http://x/v1" }).message).toBe("boom");
  });

  it("keeps the language for the next start", () => {
    setUiLang("ar");
    setMessageLang("en");
    loadUiLang();
    expect(messageLang()).toBe("ar");
    setUiLang("en");
  });
});
