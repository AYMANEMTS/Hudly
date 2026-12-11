import { describe, expect, it } from "vitest";
import { normalizeRemote } from "../src/projects.ts";
import { toSendKeys } from "../src/tools/desktop.ts";
import { rangeOf } from "../src/work.ts";

describe("normalizeRemote", () => {
  it.each([
    ["https://github.com/Acme/Shop-API.git", "github.com/acme/shop-api"],
    ["git@github.com:acme/shop-api.git", "github.com/acme/shop-api"],
    ["https://user:token@gitlab.com/acme/shop/", "gitlab.com/acme/shop"],
    ["ssh://git@host.dev:2222/acme/shop.git", "host.dev:2222/acme/shop"],
  ])("%s → %s", (url, expected) => {
    expect(normalizeRemote(url)).toBe(expected);
  });
});

describe("toSendKeys", () => {
  it.each([
    ["ctrl+s", "^s"],
    ["ctrl+shift+s enter", "^+s{ENTER}"],
    ["alt+f4", "%{F4}"],
    ["tab tab", "{TAB}{TAB}"],
    ["shift+(", "+{(}"],
  ])("%s → %s", (keys, expected) => {
    expect(toSendKeys(keys)).toBe(expected);
  });
});

describe("rangeOf", () => {
  const now = new Date(2026, 11, 11, 15, 30);
  const midnight = new Date(2026, 11, 11);

  it("today runs from local midnight to now", () => {
    expect(rangeOf("today", now)).toEqual({ from: midnight, to: now });
  });

  it("yesterday is the whole previous day", () => {
    expect(rangeOf("yesterday", now)).toEqual({ from: new Date(2026, 11, 10), to: midnight });
  });

  it("last 7 days includes today", () => {
    expect(rangeOf("last_7_days", now).from).toEqual(new Date(2026, 11, 5));
  });
});
