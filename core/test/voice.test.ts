import { describe, expect, it } from "vitest";
import { chunkSentences, mostlyArabicScript, speakable } from "../src/voice.ts";

describe("speakable", () => {
  it("replaces code blocks and strips markdown, links and emoji", () => {
    const out = speakable("**Done**! See [docs](https://x.dev) 🎉\n```js\nrun()\n```\n- `pnpm add zod`");
    expect(out).not.toMatch(/[*`]|🎉|https?:/u);
    expect(out).toContain("Done");
    expect(out).toContain("docs");
    expect(out).toContain("(code f l'écran)");
    expect(out).toContain("pnpm add zod");
  });

  it("turns Darija digits inside words into letters", () => {
    expect(speakable("sa7bi, 3afak, 9ra")).toBe("sahbi, aafak, qra");
  });

  it("keeps digits that are numbers", () => {
    expect(speakable("At 3 pm, 7 files")).toBe("At 3 pm, 7 files");
  });

  it("drops tables", () => {
    expect(speakable("Before\n| a | b |\n|---|---|\nAfter")).toBe("Before\nAfter");
  });
});

describe("mostlyArabicScript", () => {
  it("detects Arabic-script text", () => {
    expect(mostlyArabicScript("مرحبا بك")).toBe(true);
    expect(mostlyArabicScript("Salam, labas?")).toBe(false);
    expect(mostlyArabicScript("123")).toBe(false);
  });
});

describe("chunkSentences", () => {
  it("keeps pieces under the limit and loses no text", () => {
    const text = "One sentence here. Another one! A third? And the last line.";
    const chunks = chunkSentences(text, 25);
    expect(chunks.every((c) => c.length <= 25)).toBe(true);
    expect(chunks.join(" ")).toBe(text);
  });
});
