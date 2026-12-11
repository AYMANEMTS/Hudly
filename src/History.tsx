// Past chats, newest first. The search bar filters them (every word must appear in the chat);
// a click or Enter opens one to read and continue. Delete asks for a second click.

import { useState } from "react";
import type { SessionSummary } from "../shared/protocol";
import { type UiLang, useT } from "./i18n";

export function History(props: {
  items: SessionSummary[] | null;
  selected: number;
  currentId: string | null;
  query: string;
  lang: UiLang;
  onHover: (i: number) => void;
  onOpen: (item: SessionSummary) => void;
  onDelete: (item: SessionSummary) => void;
}) {
  const { items, selected, currentId, query, lang, onHover, onOpen, onDelete } = props;
  const t = useT();
  const [armed, setArmed] = useState<string | null>(null);

  if (!items) return <div className="muted empty">…</div>;
  if (!items.length) return <div className="muted empty">{query ? t.noChatsFound : t.noChats}</div>;

  return (
    <div className="menu history" role="listbox">
      {items.map((item, i) => (
        <div
          key={item.id}
          role="option"
          aria-selected={i === selected}
          className={`row ${i === selected ? "sel" : ""}`}
          onMouseEnter={() => onHover(i)}
          onMouseLeave={() => armed === item.id && setArmed(null)}
          onClick={() => onOpen(item)}
        >
          <span className="row-label">
            {item.title}
            {item.id === currentId && <span className="badge">{t.currentChat}</span>}
            <span className="row-sub">{item.preview}</span>
          </span>
          <span className="keys">{timeLabel(item.updatedAt, lang)}</span>
          <button
            className={`mini ${armed === item.id ? "danger" : ""}`}
            title={t.deleteChat}
            aria-label={t.deleteChat}
            onClick={(e) => {
              e.stopPropagation();
              if (armed === item.id) {
                setArmed(null);
                onDelete(item);
              } else setArmed(item.id);
            }}
          >
            {armed === item.id ? t.sure : "✕"}
          </button>
        </div>
      ))}
    </div>
  );
}

const LOCALE: Record<UiLang, string> = { en: "en-GB", fr: "fr-FR", ar: "ar-MA", darija: "fr-MA" };

/** "14:05" today, "Mon 14:05" this week, else "12 Nov". */
export function timeLabel(iso: string, lang: UiLang, now = new Date()): string {
  const d = new Date(iso);
  const locale = LOCALE[lang];
  const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const days = Math.floor((startOfDay(now) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return time;
  if (days < 7) return `${d.toLocaleDateString(locale, { weekday: "short" })} ${time}`;
  return d.toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
