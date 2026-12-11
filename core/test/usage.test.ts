import { beforeEach, describe, expect, it } from "vitest";
import { addUsage } from "../src/providers/openai-compatible.ts";
import { clearUsage, costOf, dayKey, recordUsage, setPrice, usageReport } from "../src/usage.ts";

const now = new Date(2026, 11, 11, 15, 0);
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("usage", () => {
  beforeEach(() => {
    clearUsage();
    setPrice("p/priced", null);
  });

  it("uses the provider's cost first, then the user's price, else none", () => {
    expect(costOf({ input: 1000, output: 1000, cost: 0.5 }, { input: 1, output: 1 })).toBe(0.5);
    expect(costOf({ input: 1_000_000, output: 500_000 }, { input: 2, output: 10 })).toBe(7);
    expect(costOf({ input: 10, output: 10 }, undefined)).toBeUndefined();
  });

  it("adds replies to today's totals, with the cost when a price is set", () => {
    setPrice("p/priced", { input: 1, output: 2 });
    const r = recordUsage("p", "priced", { input: 1_000_000, output: 1_000_000 }, now);
    expect(r.cost).toBe(3);
    recordUsage("p", "priced", { input: 500, output: 100 }, now);
    recordUsage("p", "free", { input: 10, output: 5 }, now);
    const today = usageReport(now).today;
    expect(today["p/priced"]).toMatchObject({ input: 1_000_500, output: 1_000_100, replies: 2 });
    expect(today["p/free"].cost).toBeUndefined();
  });

  it("splits today, 7 days and 30 days, and drops days past 90", () => {
    recordUsage("p", "m", { input: 1, output: 1 }, daysAgo(100));
    recordUsage("p", "m", { input: 1, output: 1 }, daysAgo(20));
    recordUsage("p", "m", { input: 1, output: 1 }, daysAgo(3));
    recordUsage("p", "m", { input: 1, output: 1 }, now);
    const r = usageReport(now);
    expect([r.today["p/m"].replies, r.week["p/m"].replies, r.month["p/m"].replies]).toEqual([1, 2, 3]);
    expect(dayKey(now)).toBe("2026-12-11");
  });

  it("refuses prices that are not numbers", () => {
    expect(() => setPrice("p/m", { input: Number.NaN, output: 1 })).toThrow();
    expect(() => setPrice("p/m", { input: -1, output: 1 })).toThrow();
  });

  it("sums tool rounds, keeping the cost only when every round had one", () => {
    const both = addUsage({ input: 1, output: 2, cost: 0.1 }, { input: 3, output: 4, cost: 0.2 });
    expect(both).toMatchObject({ input: 4, output: 6 });
    expect(both?.cost).toBeCloseTo(0.3);
    expect(addUsage({ input: 1, output: 2, cost: 0.1 }, { input: 3, output: 4 })).toEqual({ input: 4, output: 6 });
    expect(addUsage(undefined, { input: 1, output: 1 })).toEqual({ input: 1, output: 1 });
  });
});
