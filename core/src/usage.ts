// Token use per reply and per day, and its cost when it can be known: the provider reports it
// (OpenRouter does), or the user typed the model's price in Settings → Usage.
// Stored in DATA_DIR/usage.json; only counts and prices, never any chat text.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelPrice, ReplyUsage, UsageReport, UsageTotals } from "../../shared/protocol.ts";
import { DATA_DIR } from "./paths.ts";
import { m } from "./messages.ts";

const FILE = join(DATA_DIR, "usage.json");
/** Days kept; older ones are dropped on the next write. */
const KEEP_DAYS = 90;

interface UsageFile {
  /** "YYYY-MM-DD" (local) → "provider/model" → totals. */
  days: Record<string, Record<string, UsageTotals>>;
  /** "provider/model" → USD per 1M tokens. */
  prices: Record<string, ModelPrice>;
}

function load(): UsageFile {
  try {
    if (existsSync(FILE)) {
      const raw = JSON.parse(readFileSync(FILE, "utf8")) as Partial<UsageFile>;
      return { days: raw.days ?? {}, prices: raw.prices ?? {} };
    }
  } catch {
    /* corrupt file: start over rather than break chat */
  }
  return { days: {}, prices: {} };
}

function save(data: UsageFile): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
  renameSync(`${FILE}.tmp`, FILE);
}

export const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const modelKey = (provider: string, model: string) => `${provider}/${model}`;

/** Cost of one reply: the provider's own figure first, else the user's price, else unknown. */
export function costOf(usage: ReplyUsage, price: ModelPrice | undefined): number | undefined {
  if (usage.cost !== undefined) return usage.cost;
  if (!price) return undefined;
  return (usage.input * price.input + usage.output * price.output) / 1_000_000;
}

/** Adds one reply to today's totals and returns it with its cost filled in when known. */
export function recordUsage(provider: string, model: string, usage: ReplyUsage, now = new Date()): ReplyUsage {
  const data = load();
  const key = modelKey(provider, model);
  const cost = costOf(usage, data.prices[key]);
  const day = (data.days[dayKey(now)] ??= {});
  const t = (day[key] ??= { input: 0, output: 0, replies: 0 });
  t.input += usage.input;
  t.output += usage.output;
  t.replies += 1;
  if (cost !== undefined) t.cost = (t.cost ?? 0) + cost;

  const oldest = dayKey(new Date(now.getTime() - KEEP_DAYS * 86_400_000));
  for (const d of Object.keys(data.days)) if (d < oldest) delete data.days[d];
  save(data);
  return cost === undefined ? usage : { ...usage, cost };
}

/** Totals per model for today, the last 7 and the last 30 days, plus the saved prices. */
export function usageReport(now = new Date()): UsageReport {
  const data = load();
  const since = (days: number) => dayKey(new Date(now.getTime() - (days - 1) * 86_400_000));
  const sum = (from: string) => {
    const out: Record<string, UsageTotals> = {};
    for (const [d, models] of Object.entries(data.days)) {
      if (d < from) continue;
      for (const [key, t] of Object.entries(models)) {
        const o = (out[key] ??= { input: 0, output: 0, replies: 0 });
        o.input += t.input;
        o.output += t.output;
        o.replies += t.replies;
        if (t.cost !== undefined) o.cost = (o.cost ?? 0) + t.cost;
      }
    }
    return out;
  };
  return { today: sum(dayKey(now)), week: sum(since(7)), month: sum(since(30)), prices: data.prices };
}

/** Settings → Usage: USD per 1M input/output tokens; null removes it. Costs from now on use it. */
export function setPrice(key: string, price: ModelPrice | null): void {
  const data = load();
  if (price) {
    const ok = (n: number) => Number.isFinite(n) && n >= 0 && n < 10_000;
    if (!ok(price.input) || !ok(price.output)) throw new Error(m().pricesInvalid);
    data.prices[key] = { input: price.input, output: price.output };
  } else delete data.prices[key];
  save(data);
}

export function clearUsage(): void {
  save({ ...load(), days: {} });
}
