// Settings → MCP: servers whose tools the assistant can use (GitHub, Jira, Slack, databases...).
// A server is a command started on this PC or a URL. Secrets (environment values, a token) go to
// the core once, are stored encrypted, and never come back: only the variable names are shown.

import { useState } from "react";
import type { ClientMessage, McpServerInfo, ServerMessage } from "../shared/protocol";
import type { AskCore } from "./AiSettings";
import { useT } from "./i18n";

type McpSaved = Extract<ServerMessage, { type: "mcpSaved" }>;

const newId = () => crypto.randomUUID();

interface Form {
  id?: string;
  name: string;
  kind: "command" | "url";
  command: string;
  url: string;
  secret: string;
  /** Saved secret: env names (command) or "a token is saved" (URL). */
  saved: string[];
  hasSecret: boolean;
}

const empty: Form = { name: "", kind: "command", command: "", url: "", secret: "", saved: [], hasSecret: false };

function Dot({ s }: { s: McpServerInfo }) {
  const cls = s.state === "ready" ? "ok" : s.state === "error" ? "down" : "";
  return <span className={`health-dot ${cls}`} />;
}

export function McpSettings(props: { servers: McpServerInfo[]; ask: AskCore; send: (msg: ClientMessage) => void }) {
  const { servers, ask, send } = props;
  const t = useT();
  const [form, setForm] = useState<Form | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);

  const line = (s: McpServerInfo) => {
    if (!s.enabled) return t.mcpState.off;
    if (s.state === "connecting") return t.mcpState.connecting;
    if (s.state === "error") return s.message ?? t.mcpState.error;
    return t.mcpTools(s.tools.length);
  };

  const edit = (s: McpServerInfo) => {
    setJson(null);
    setStatus(null);
    setForm({
      id: s.id,
      name: s.name,
      kind: s.url ? "url" : "command",
      command: s.command ?? "",
      url: s.url ?? "",
      secret: "",
      saved: s.envNames,
      hasSecret: s.hasSecret,
    });
  };

  const save = async () => {
    if (!form) return;
    setWorking(true);
    setStatus(null);
    const res = await ask<McpSaved>({
      type: "saveMcp",
      reqId: newId(),
      id: form.id,
      name: form.name,
      command: form.kind === "command" ? form.command : undefined,
      url: form.kind === "url" ? form.url : undefined,
      secret: form.secret || undefined,
    });
    setWorking(false);
    setStatus({ ok: res.ok, text: res.message });
    if (res.ok) setForm(null);
    // Saved even though it failed to start: keep the form, now editing it, so a retry does not add a copy.
    else if (res.id) setForm({ ...form, id: res.id });
  };

  const importJson = async () => {
    if (json === null) return;
    setWorking(true);
    setStatus(null);
    const res = await ask<McpSaved>({
      type: "importMcp",
      reqId: newId(),
      json,
    });
    setWorking(false);
    setStatus({ ok: res.ok, text: res.message });
    if (res.ok) setJson(null);
  };

  const secretHint = form
    ? form.kind === "command"
      ? form.saved.length
        ? t.mcpEnvSaved(form.saved.join(", "))
        : t.mcpEnvHint
      : form.hasSecret
        ? t.mcpTokenSaved
        : t.mcpTokenHint
    : "";

  return (
    <>
      <div className="section">
        {t.mcp} {servers.length > 0 && <span className="count">{servers.length}</span>}
      </div>
      {servers.map((s) => (
        <div key={s.id} className="row ai-row">
          <div className="ai-pick" title={s.tools.join(", ")}>
            <Dot s={s} />
            <span className="row-label">{s.name}</span>
            <span className="keys mcp-line">{line(s)}</span>
          </div>
          {s.enabled && s.state === "error" && (
            <button className="mini" onClick={() => send({ type: "restartMcp", id: s.id })} title={t.mcpRetry}>
              ↻
            </button>
          )}
          <button
            className="mini"
            onClick={() => send({ type: "setMcpEnabled", id: s.id, enabled: !s.enabled })}
            title={s.enabled ? t.off : t.on}
          >
            {s.enabled ? t.on : t.off}
          </button>
          <button className="mini" onClick={() => edit(s)}>
            {t.edit}
          </button>
          <button
            className="mini"
            onClick={() => {
              if (armed !== s.id) return setArmed(s.id);
              send({ type: "removeMcp", id: s.id });
              setArmed(null);
            }}
            onBlur={() => setArmed(null)}
            title={t.remove}
            aria-label={t.remove}
          >
            {armed === s.id ? t.sure : "✕"}
          </button>
        </div>
      ))}

      {!form && json === null && (
        <>
          <button
            className="row add-row"
            onClick={() => {
              setStatus(null);
              setForm({ ...empty });
            }}
          >
            <span className="row-label">{t.mcpAdd}</span>
          </button>
          <button
            className="row add-row"
            onClick={() => {
              setStatus(null);
              setJson("");
            }}
          >
            <span className="row-label">{t.mcpPaste}</span>
          </button>
          {status && <div className={`form-status ${status.ok ? "ok" : "bad"}`}>{status.text}</div>}
          <div className="hint mcp-hint">{t.mcpHint}</div>
        </>
      )}

      {json !== null && (
        <div className="ai-form">
          <textarea
            className="mcp-json"
            value={json}
            onChange={(e) => setJson(e.target.value)}
            placeholder={t.mcpJsonPlaceholder}
            spellCheck={false}
            rows={7}
          />
          <div className="hint">{t.mcpJsonHint}</div>
          {status && <div className={`form-status ${status.ok ? "ok" : "bad"}`}>{status.text}</div>}
          <div className="form-actions">
            <span className="spacer" />
            <button className="pill" disabled={working} onClick={() => setJson(null)}>
              {t.cancel}
            </button>
            <button className="pill primary" disabled={working || !json.trim()} onClick={() => void importJson()}>
              {working ? "…" : t.mcpImport}
            </button>
          </div>
        </div>
      )}

      {form && (
        <div className="ai-form">
          <label className="field">
            <span>{t.name}</span>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="GitHub"
            />
          </label>
          <div className="pills">
            {(["command", "url"] as const).map((k) => (
              <button
                key={k}
                className={`pill ${form.kind === k ? "active" : ""}`}
                onClick={() => setForm({ ...form, kind: k })}
              >
                {k === "command" ? t.mcpKindCommand : t.mcpKindUrl}
              </button>
            ))}
          </div>
          {form.kind === "command" ? (
            <label className="field">
              <span>{t.mcpCommand}</span>
              <input
                value={form.command}
                onChange={(e) => setForm({ ...form, command: e.target.value })}
                placeholder="npx -y @modelcontextprotocol/server-github"
                spellCheck={false}
              />
            </label>
          ) : (
            <label className="field">
              <span>URL</span>
              <input
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder="https://…/mcp"
                spellCheck={false}
              />
            </label>
          )}
          {form.kind === "command" ? (
            <label className="field top">
              <span>{t.mcpEnv}</span>
              <textarea
                value={form.secret}
                onChange={(e) => setForm({ ...form, secret: e.target.value })}
                placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=…"
                spellCheck={false}
                autoComplete="off"
                rows={2}
              />
            </label>
          ) : (
            <label className="field">
              <span>{t.mcpToken}</span>
              <input
                type="password"
                value={form.secret}
                onChange={(e) => setForm({ ...form, secret: e.target.value })}
                placeholder={form.hasSecret ? t.keySaved : t.mcpTokenOptional}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          )}
          <div className="hint">
            {secretHint} {t.encrypted}
          </div>
          {status && <div className={`form-status ${status.ok ? "ok" : "bad"}`}>{status.text}</div>}
          <div className="form-actions">
            <span className="spacer" />
            <button
              className="pill"
              disabled={working}
              onClick={() => {
                setForm(null);
                setStatus(null);
              }}
            >
              {t.cancel}
            </button>
            <button className="pill primary" disabled={working || !form.name.trim()} onClick={() => void save()}>
              {working ? "…" : t.mcpConnect}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
