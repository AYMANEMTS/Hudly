// Settings → Usage: tokens per model for today, 7 or 30 days, and the cost when it is known
// (the provider reports it, or the user typed the model's price per 1M tokens here).

import { useEffect, useState } from "react";
import type { ClientMessage, ReplyUsage, UsageReport, UsageTotals } from "../shared/protocol";
import { useT } from "./i18n";

type Period = "today" | "week" | "month";

/** 1234 → "1.2k", 2500000 → "2.5M". */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Small costs need more decimals: $0.0004, $0.12, $3.40. */
export function usd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

/** The line under an answer: "1.2k → 210 tokens · $0.0004". */
export function usageLine(u: ReplyUsage, word: string): string {
  return `${tokens(u.input)} → ${tokens(u.output)} ${word}${u.cost !== undefined ? ` · ${usd(u.cost)}` : ""}`;
}

export function UsageSettings(props: { report: UsageReport | null; send: (msg: ClientMessage) => void }) {
  const { report, send } = props;
  const t = useT();
  const [period, setPeriod] = useState<Period>("today");
  const [editing, setEditing] = useState<{ key: string; input: string; output: string } | null>(null);
  const [sure, setSure] = useState(false);

  useEffect(() => send({ type: "getUsage" }), [send]);

  if (!report) return null;
  const rows = Object.entries(report[period]).sort((a, b) => b[1].input + b[1].output - (a[1].input + a[1].output));
  const total = rows.reduce<UsageTotals>(
    (s, [, r]) => ({
      input: s.input + r.input,
      output: s.output + r.output,
      replies: s.replies + r.replies,
      cost: r.cost !== undefined ? (s.cost ?? 0) + r.cost : s.cost,
    }),
    { input: 0, output: 0, replies: 0 },
  );
  const savePrice = () => {
    if (!editing) return;
    const input = Number(editing.input.replace(",", "."));
    const output = Number(editing.output.replace(",", "."));
    send({ type: "setPrice", key: editing.key, price: { input, output } });
    setEditing(null);
  };

  return (
    <>
      <div className="section">{t.usage}</div>
      <div className="assistant">
        <div className="pills">
          {(["today", "week", "month"] as const).map((p) => (
            <button key={p} className={`pill ${period === p ? "active" : ""}`} onClick={() => setPeriod(p)}>
              {t.periods[p]}
            </button>
          ))}
        </div>

        {rows.length === 0 && <div className="hint">{t.usageEmpty}</div>}
        {rows.map(([key, r]) => {
          const price = report.prices[key];
          return (
            <div key={key} className="memory-row usage-row">
              <div className="memory-text">
                {key}
                <div className="memory-meta">
                  {t.usageCounts(tokens(r.input), tokens(r.output), r.replies)}
                  {price && ` · ${t.priceShort(price.input, price.output)}`}
                </div>
                {editing?.key === key && (
                  <div className="price-form">
                    <label className="field">
                      <span>{t.priceIn}</span>
                      <input
                        inputMode="decimal"
                        value={editing.input}
                        onChange={(e) => setEditing({ ...editing, input: e.target.value })}
                        placeholder="2.50"
                      />
                    </label>
                    <label className="field">
                      <span>{t.priceOut}</span>
                      <input
                        inputMode="decimal"
                        value={editing.output}
                        onChange={(e) => setEditing({ ...editing, output: e.target.value })}
                        placeholder="10"
                        onKeyDown={(e) => e.key === "Enter" && savePrice()}
                      />
                    </label>
                    <div className="hint">{t.priceHint}</div>
                    <div className="form-actions">
                      <button className="pill active" onClick={savePrice}>
                        {t.save}
                      </button>
                      {price && (
                        <button
                          className="pill"
                          onClick={() => {
                            send({ type: "setPrice", key, price: null });
                            setEditing(null);
                          }}
                        >
                          {t.removePrice}
                        </button>
                      )}
                      <button className="pill" onClick={() => setEditing(null)}>
                        {t.cancel}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <span className="usage-cost">{r.cost !== undefined ? usd(r.cost) : "—"}</span>
              {editing?.key !== key && (
                <button
                  className="mini"
                  onClick={() =>
                    setEditing({
                      key,
                      input: price ? String(price.input) : "",
                      output: price ? String(price.output) : "",
                    })
                  }
                >
                  {t.setPrice}
                </button>
              )}
            </div>
          );
        })}

        {rows.length > 1 && (
          <div className="memory-row usage-row total">
            <div className="memory-text">
              {t.total}
              <div className="memory-meta">
                {t.usageCounts(tokens(total.input), tokens(total.output), total.replies)}
              </div>
            </div>
            <span className="usage-cost">{total.cost !== undefined ? usd(total.cost) : "—"}</span>
          </div>
        )}

        <div className="hint">{t.usageHint}</div>
        {rows.length > 0 && (
          <div className="form-actions">
            <span className="spacer" />
            <button
              className={`pill ${sure ? "danger" : ""}`}
              onClick={() => {
                if (!sure) return setSure(true);
                send({ type: "clearUsage" });
                setSure(false);
              }}
              onBlur={() => setSure(false)}
            >
              {sure ? t.forgetAllSure : t.clearUsage}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
