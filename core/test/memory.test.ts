import { beforeEach, describe, expect, it } from "vitest";
import { dueReminders, forget, forgetAll, listMemory, memoryForPrompt, parseLocal, remember } from "../src/memory.ts";

beforeEach(() => {
  forgetAll();
});

describe("parseLocal", () => {
  const tenLocal = new Date(2026, 11, 6, 10, 0).getTime();

  it("reads a plain date-time as the user's wall clock", () => {
    expect(parseLocal("2026-12-06T10:00")).toBe(tenLocal);
  });

  it("drops a Z or an offset the model adds", () => {
    expect(parseLocal("2026-12-06T10:00Z")).toBe(tenLocal);
    expect(parseLocal("2026-12-06T10:00:00+01:00")).toBe(tenLocal);
    expect(parseLocal("2026-12-06T10:00-0500")).toBe(tenLocal);
  });

  it("puts a date alone at 09:00", () => {
    expect(parseLocal("2026-12-06")).toBe(new Date(2026, 11, 6, 9, 0).getTime());
  });

  it("returns NaN for text that is not a date", () => {
    expect(parseLocal("tomorrow morning")).toBeNaN();
  });
});

describe("remember", () => {
  it("saves a fact and lists it", () => {
    const { item, updated } = remember({ text: "Prefers pnpm over npm.", kind: "preference" });
    expect(updated).toBe(false);
    expect(item.kind).toBe("preference");
    expect(listMemory().map((m) => m.text)).toEqual(["Prefers pnpm over npm."]);
  });

  it("updates the same text instead of adding a copy", () => {
    remember({ text: "Works on the shop API." });
    const again = remember({ text: "  works on the   SHOP api. ", project: "shop" });
    expect(again.updated).toBe(true);
    expect(listMemory()).toHaveLength(1);
    expect(listMemory()[0].project).toBe("shop");
  });

  it.each([
    "Password for the server is hunter2",
    "my api key: abc",
    "mot de passe du wifi",
    "token sk-abcdefghijklmnop",
    "ghp_abcdefghijklmnopqrstuvwxyz",
  ])("refuses secrets: %s", (text) => {
    expect(() => remember({ text })).toThrow(/NOT SAVED/);
    expect(listMemory()).toHaveLength(0);
  });

  it("makes an item with a due date a reminder, stored in UTC", () => {
    const { item } = remember({ text: "Send the invoice to Acme.", due: "2026-12-06T10:00Z" });
    expect(item.kind).toBe("reminder");
    expect(Date.parse(item.due!)).toBe(new Date(2026, 11, 6, 10, 0).getTime());
  });

  it("rejects a due date it cannot read", () => {
    expect(() => remember({ text: "Call the bank.", due: "someday" })).toThrow(/not a date/);
  });
});

describe("reminders and prompt", () => {
  it("lists only reminders that are due", () => {
    remember({ text: "Past reminder.", due: "2020-01-01T10:00" });
    remember({ text: "Future reminder.", due: "2099-01-01T10:00" });
    expect(dueReminders().map((m) => m.text)).toEqual(["Past reminder."]);
  });

  it("puts items with their id in the prompt and flags due ones", () => {
    const { item } = remember({ text: "Past reminder.", due: "2020-01-01T10:00" });
    const prompt = memoryForPrompt();
    expect(prompt).toContain(item.id);
    expect(prompt).toContain("DUE NOW");
  });

  it("forgets an item by id", () => {
    const { item } = remember({ text: "Temporary fact." });
    forget(item.id);
    expect(listMemory()).toHaveLength(0);
  });
});
