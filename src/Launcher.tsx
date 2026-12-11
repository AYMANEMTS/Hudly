// Launcher results under the search bar while the user types: "Ask <name>" first (Enter still
// asks the AI), then matching commands, projects and installed apps, found locally with no AI.

import type { ReactNode } from "react";
import type { SearchResult } from "../shared/protocol";
import { useT } from "./i18n";

export type LauncherRow =
  | { type: "ask"; text: string }
  | { type: "command"; label: string; icon: ReactNode; run: () => void }
  | { type: "result"; result: SearchResult };

export function Launcher(props: {
  rows: LauncherRow[];
  selected: number;
  name: string;
  onHover: (i: number) => void;
  onRun: (row: LauncherRow, app?: "explorer" | "terminal") => void;
}) {
  const { rows, selected, name, onHover, onRun } = props;
  const t = useT();

  return (
    <div className="menu launcher-results" role="listbox">
      {rows.map((row, i) => {
        const key = row.type === "result" ? `${row.result.kind}:${row.result.id}` : `${row.type}:${i}`;
        return (
          <div
            key={key}
            role="option"
            aria-selected={i === selected}
            className={`row ${i === selected ? "sel" : ""}`}
            onMouseEnter={() => onHover(i)}
            onClick={() => onRun(row)}
          >
            <span className="row-icon">{iconOf(row)}</span>
            <span className="row-label">
              {row.type === "ask" ? (
                <>
                  {t.askName(name)} <span className="muted">“{row.text}”</span>
                </>
              ) : row.type === "command" ? (
                row.label
              ) : (
                <>
                  {row.result.title}
                  {row.result.subtitle && <span className="row-sub">{row.result.subtitle}</span>}
                </>
              )}
            </span>
            {row.type === "result" && row.result.kind === "project" ? (
              <span className="row-actions">
                <button
                  className="mini"
                  title={t.openFolder}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRun(row, "explorer");
                  }}
                >
                  {t.folder}
                </button>
                <button
                  className="mini"
                  title={t.openTerminal}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRun(row, "terminal");
                  }}
                >
                  {t.terminal}
                </button>
              </span>
            ) : (
              <span className="keys">{kindLabel(row, t)}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function kindLabel(row: LauncherRow, t: ReturnType<typeof useT>): string {
  if (row.type === "ask") return "Enter";
  if (row.type === "command") return t.kinds.command;
  return row.result.kind === "app" ? t.kinds.app : t.kinds.project;
}

function iconOf(row: LauncherRow): ReactNode {
  if (row.type === "command") return row.icon;
  if (row.type === "ask") return <SparkIcon />;
  return row.result.kind === "project" ? <CodeIcon /> : <WindowIcon />;
}

const svg = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8 };

const SparkIcon = () => (
  <svg {...svg}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />
  </svg>
);
const CodeIcon = () => (
  <svg {...svg}>
    <path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
  </svg>
);
const WindowIcon = () => (
  <svg {...svg}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M3 9h18" />
  </svg>
);
