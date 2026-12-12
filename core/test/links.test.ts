import { describe, expect, it } from "vitest";
import { safeHref } from "../../shared/links.ts";

describe("links in answers", () => {
  it("opens web and mail links", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("http://localhost:3000")).toBe("http://localhost:3000/");
    expect(safeHref("mailto:someone@example.com")).toBe("mailto:someone@example.com");
  });

  it("refuses anything that could run code or open local files", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<b>x</b>",
      "file:///C:/Windows",
      "vbscript:x",
      "relative/path",
      "",
      undefined,
    ])
      expect(safeHref(bad)).toBeNull();
  });
});
