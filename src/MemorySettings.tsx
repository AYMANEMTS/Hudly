// Settings → Memory: everything the assistant remembers, so the user can check it and delete
// what is wrong or private. The assistant itself saves items with its remember tool during chats.

import { useState } from "react";
import type { ClientMessage, MemoryItem } from "../shared/protocol";
import { useT } from "./i18n";

export const dueLabel = (iso: string, lang: string) =>
  new Date(iso).toLocaleString(lang === "darija" ? "fr" : lang, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export function MemorySettings(props: { items: MemoryItem[]; lang: string; send: (msg: ClientMessage) => void }) {
  const { items, lang, send } = props;
  const t = useT();
  const [sure, setSure] = useState(false);

  // Newest first: what was just learned is what the user most likely wants to check.
  const list = [...items].reverse();

  return (
    <>
      <div className="section">
        {t.memory} {items.length > 0 && <span className="count">{items.length}</span>}
      </div>
      <div className="assistant">
        {list.length === 0 && <div className="hint">{t.memoryEmpty}</div>}
        {list.map((m) => (
          <div key={m.id} className="memory-row">
            <div className="memory-text">
              {m.text}
              <div className="memory-meta">
                {t.memoryKinds[m.kind]}
                {m.project ? ` · ${m.project}` : ""}
                {m.due ? ` · ${dueLabel(m.due, lang)}` : ""}
              </div>
            </div>
            <button
              className="mini"
              title={t.remove}
              aria-label={t.remove}
              onClick={() => send({ type: "forgetMemory", id: m.id })}
            >
              ✕
            </button>
          </div>
        ))}
        <div className="hint">{t.memoryHint}</div>
        {items.length > 0 && (
          <div className="form-actions">
            <span className="spacer" />
            <button
              className={`pill ${sure ? "danger" : ""}`}
              onClick={() => {
                if (!sure) return setSure(true);
                send({ type: "forgetAllMemory" });
                setSure(false);
              }}
              onBlur={() => setSure(false)}
            >
              {sure ? t.forgetAllSure : t.forgetAll}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
