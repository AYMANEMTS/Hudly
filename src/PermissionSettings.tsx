// Settings → Permissions: what the assistant may do on this PC, per group of tools, and the
// activity log of everything it did (or tried), so the user can trust it and check it.

import { useState } from "react";
import type { AuditEntry, ClientMessage, Permissions } from "../shared/protocol";
import { levelsFor, TOOL_GROUPS } from "../shared/protocol";
import { useT } from "./i18n";

const time = (iso: string, lang: string) =>
  new Date(iso).toLocaleString(lang === "darija" ? "fr" : lang, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export function PermissionSettings(props: {
  permissions: Permissions;
  audit: AuditEntry[] | null;
  lang: string;
  send: (msg: ClientMessage) => void;
}) {
  const { permissions, audit, lang, send } = props;
  const t = useT();
  const [sure, setSure] = useState(false);

  return (
    <>
      <div className="section">{t.permissions}</div>
      <div className="assistant">
        {TOOL_GROUPS.map((g) => (
          <div key={g} className="perm-row">
            <div className="perm-text">
              {t.toolGroups[g].label}
              <div className="memory-meta">{t.toolGroups[g].hint}</div>
            </div>
            <div className="pills">
              {levelsFor(g).map((level) => (
                <button
                  key={level}
                  className={`pill ${permissions[g] === level ? (level === "deny" ? "active danger" : "active") : ""}`}
                  onClick={() => send({ type: "setPermission", group: g, level })}
                >
                  {t.levels[level]}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="hint">{t.permissionsHint}</div>
      </div>

      <div className="section">
        {t.activity} {audit && audit.length > 0 && <span className="count">{audit.length}</span>}
      </div>
      <div className="assistant">
        {audit === null ? (
          <div className="form-actions">
            <button className="pill" onClick={() => send({ type: "getAudit" })}>
              {t.activityShow}
            </button>
          </div>
        ) : (
          <>
            {audit.length === 0 && <div className="hint">{t.activityEmpty}</div>}
            {audit.slice(0, 50).map((e, i) => (
              <div key={`${e.at}-${i}`} className="memory-row">
                <div className="memory-text">
                  <span className={`outcome ${e.outcome}`}>{t.outcomes[e.outcome]}</span> {e.tool}
                  <div className="memory-meta">
                    {time(e.at, lang)}
                    {e.detail ? ` · ${e.detail}` : ""}
                  </div>
                </div>
              </div>
            ))}
            <div className="form-actions">
              <button className="pill" onClick={() => send({ type: "getAudit" })}>
                {t.refresh}
              </button>
              <span className="spacer" />
              {audit.length > 0 && (
                <button
                  className={`pill ${sure ? "danger" : ""}`}
                  onClick={() => {
                    if (!sure) return setSure(true);
                    send({ type: "clearAudit" });
                    setSure(false);
                  }}
                  onBlur={() => setSure(false)}
                >
                  {sure ? t.forgetAllSure : t.clearActivity}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
