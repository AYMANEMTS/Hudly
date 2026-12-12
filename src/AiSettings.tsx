// Settings → AI: the user's AI providers. Pick one, or connect a new one with your own key
// (OpenAI, Gemini, Claude, OpenRouter, Groq, a local Ollama, or any OpenAI-compatible server).
// The key goes to the core, which tests it and stores it encrypted; it never comes back to the UI.

import { useEffect, useState } from "react";
import type { ClientMessage, ProviderHealth, ProviderInfo, ServerMessage } from "../shared/protocol";
import { type Strings, useT } from "./i18n";

type Check = Extract<ServerMessage, { type: "providerCheck" }>;
type Saved = Extract<ServerMessage, { type: "providerSaved" }>;

type McpSaved = Extract<ServerMessage, { type: "mcpSaved" }>;

export type AskCore = <T extends Check | Saved | McpSaved>(msg: ClientMessage & { reqId: string }) => Promise<T>;

interface Preset {
  id: string;
  label: string;
  url: string;
  key: boolean;
  /** Help line under the form, in the app's language. */
  hint: (t: Strings) => string;
}

const PRESETS: Preset[] = [
  {
    id: "openai",
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    key: true,
    hint: (t) => t.keyHint("platform.openai.com/api-keys"),
  },
  {
    id: "gemini",
    label: "Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
    key: true,
    hint: (t) => t.keyHint("aistudio.google.com/apikey"),
  },
  {
    id: "claude",
    label: "Claude",
    url: "https://api.anthropic.com/v1",
    key: true,
    hint: (t) => t.keyHint("console.anthropic.com/settings/keys"),
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    key: true,
    hint: (t) => t.keyHint("openrouter.ai/keys"),
  },
  {
    id: "groq",
    label: "Groq",
    url: "https://api.groq.com/openai/v1",
    key: true,
    hint: (t) => t.keyHint("console.groq.com/keys"),
  },
  { id: "ollama-local", label: "Ollama", url: "http://localhost:11434/v1", key: false, hint: (t) => t.localHint },
  { id: "custom", label: "Other", url: "", key: true, hint: (t) => t.otherHint },
];

interface Form {
  /** Saved provider being edited, or a preset id for a new one. */
  id: string;
  editing: boolean;
  label: string;
  url: string;
  needsKey: boolean;
  hint: (t: Strings) => string;
  key: string;
  model: string;
  /** Backup models, tried in order when the main one fails. */
  backups: string[];
}

const newId = () => crypto.randomUUID();

/** Same rule as the core's safeId, so ids can be compared here. */
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "my-ai";

/** A new AI never overwrites a saved one: "openai", then "openai-2"... ("Other" uses its name). */
function uniqueId(base: string, taken: string[]): string {
  const root = slug(base);
  let id = root;
  for (let n = 2; taken.includes(id); n++) id = `${root}-${n}`;
  return id;
}

function fromPreset(p: Preset): Form {
  // "Other" has no good default name: the user types one (e.g. "My gateway").
  return {
    id: p.id,
    editing: false,
    label: p.id === "custom" ? "" : p.label,
    url: p.url,
    needsKey: p.key,
    hint: p.hint,
    key: "",
    model: "",
    backups: [],
  };
}

export function AiSettings(props: {
  providers: ProviderInfo[];
  active: string;
  /** Backup AI, used when the active one fails before answering. */
  fallback: string | null;
  health: Record<string, ProviderHealth>;
  busy: boolean;
  /** First run: nothing works yet, so open the form right away. */
  setupNeeded: boolean;
  ask: AskCore;
  send: (msg: ClientMessage) => void;
}) {
  const { providers, active, fallback, health, busy, setupNeeded, ask, send } = props;
  const t = useT();
  const [form, setForm] = useState<Form | null>(() => (setupNeeded ? fromPreset(PRESETS[0]) : null));
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [backupInput, setBackupInput] = useState("");
  // Checked each time Settings opens: a local server (Ollama) may have been stopped since.
  useEffect(() => send({ type: "checkHealth" }), [send, providers.length]);
  const addBackup = () => {
    const m = backupInput.trim();
    if (!form || !m || m === form.model || form.backups.includes(m) || form.backups.length >= 3) return;
    setForm({ ...form, backups: [...form.backups, m] });
    setBackupInput("");
  };
  const backupChoices = providers.filter((p) => p.id !== active && p.type === "openai-compatible" && p.ready);

  const open = (f: Form) => {
    setForm(f);
    setModels([]);
    setStatus(null);
  };

  const edit = (p: ProviderInfo) =>
    open({
      id: p.id,
      editing: true,
      label: p.label,
      url: p.baseUrl ?? "",
      needsKey: false,
      hint: (tt) => tt.editHint,
      key: "",
      model: p.model,
      backups: p.fallbackModels,
    });

  const loadModels = async () => {
    if (!form) return;
    setWorking(true);
    setStatus({ ok: true, text: t.connecting });
    const r = await ask<Check>({
      type: "checkProvider",
      reqId: newId(),
      id: form.editing ? form.id : undefined,
      baseUrl: form.url,
      apiKey: form.key || undefined,
    });
    setWorking(false);
    setModels(r.models);
    setStatus({ ok: r.ok, text: r.message });
    if (r.ok && !form.model && r.models.length) setForm({ ...form, model: r.models[0] });
  };

  const save = async () => {
    if (!form) return;
    if (!form.model.trim()) return setStatus({ ok: false, text: t.chooseModel });
    if (form.needsKey && !form.key.trim()) return setStatus({ ok: false, text: t.pasteKeyFirst });
    if (form.id === "custom" && !form.label.trim()) return setStatus({ ok: false, text: t.giveName });
    setWorking(true);
    setStatus({ ok: true, text: t.testing });
    const check = await ask<Check>({
      type: "checkProvider",
      reqId: newId(),
      id: form.editing ? form.id : undefined,
      baseUrl: form.url,
      apiKey: form.key || undefined,
      model: form.model,
    });
    if (!check.ok) {
      setWorking(false);
      return setStatus({ ok: false, text: check.message });
    }
    const saved = await ask<Saved>({
      type: "saveProvider",
      reqId: newId(),
      id: form.editing
        ? form.id
        : uniqueId(
            form.id === "custom" ? form.label : form.id,
            providers.map((p) => p.id),
          ),
      label: form.label.trim() || form.id,
      baseUrl: form.url,
      apiKey: form.key || undefined,
      model: form.model,
      fallbackModels: form.backups,
    });
    setWorking(false);
    setStatus({ ok: saved.ok, text: saved.message });
    if (saved.ok) setForm(null);
  };

  return (
    <>
      <div className="section">
        {t.ai} {setupNeeded && <span className="setup-badge">{t.connectToStart}</span>}
      </div>
      {providers.map((p) => (
        <div key={p.id} className={`row ai-row ${p.id === active ? "sel" : ""}`}>
          <button
            className="ai-pick"
            disabled={busy || !p.ready}
            onClick={() => p.id !== active && send({ type: "setProvider", provider: p.id })}
            title={p.ready ? t.useThisAi : t.keyMissing}
          >
            <HealthDot health={health[p.id]} />
            <span className="row-label">{p.label}</span>
            <span className="keys">{p.ready ? p.model : t.noKey}</span>
          </button>
          {p.custom && (
            <>
              <button className="mini" onClick={() => edit(p)} title={t.edit}>
                {t.edit}
              </button>
              <button
                className="mini"
                disabled={busy}
                onClick={() => send({ type: "removeProvider", id: p.id })}
                title={t.remove}
                aria-label={t.remove}
              >
                ✕
              </button>
            </>
          )}
        </div>
      ))}
      {!form && !setupNeeded && backupChoices.length > 0 && (
        <div className="assistant">
          <div className="perm-row">
            <div className="perm-text">
              {t.backupAi}
              <div className="memory-meta">{t.backupAiHint}</div>
            </div>
          </div>
          <div className="pills">
            <button
              className={`pill ${fallback === null || fallback === active ? "active" : ""}`}
              onClick={() => send({ type: "setFallbackProvider", id: null })}
            >
              {t.none}
            </button>
            {backupChoices.map((p) => (
              <button
                key={p.id}
                className={`pill ${fallback === p.id ? "active" : ""}`}
                onClick={() => send({ type: "setFallbackProvider", id: p.id })}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {!form && (
        <button className="row add-row" onClick={() => open(fromPreset(PRESETS[0]))}>
          <span className="row-label">{t.connectAi}</span>
        </button>
      )}
      {!form && status && <div className={`form-status ${status.ok ? "ok" : "bad"}`}>{status.text}</div>}

      {form && (
        <div className="ai-form">
          {!form.editing && (
            <div className="pills">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  className={`pill ${p.id === form.id ? "active" : ""}`}
                  onClick={() => open(fromPreset(p))}
                >
                  {p.id === "custom" ? t.other : p.label}
                </button>
              ))}
            </div>
          )}
          {(form.id === "custom" || form.editing) && (
            <label className="field">
              <span>{t.name}</span>
              <input
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                placeholder={t.myAi}
              />
            </label>
          )}
          <label className="field">
            <span>{t.server}</span>
            <input
              value={form.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
              placeholder="https://…/v1"
              spellCheck={false}
            />
          </label>
          {(form.needsKey || form.editing) && (
            <label className="field">
              <span>{t.apiKey}</span>
              <input
                type="password"
                value={form.key}
                onChange={(e) => setForm({ ...form, key: e.target.value })}
                placeholder={form.editing && providers.find((p) => p.id === form.id)?.hasKey ? t.keySaved : t.pasteKey}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          )}
          <label className="field">
            <span>{t.model}</span>
            <input
              value={form.model}
              list="ai-models"
              onChange={(e) => setForm({ ...form, model: e.target.value })}
              placeholder={t.modelPlaceholder}
              spellCheck={false}
            />
            <datalist id="ai-models">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>{t.backups}</span>
            <input
              value={backupInput}
              list="ai-models"
              onChange={(e) => setBackupInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addBackup();
                }
              }}
              placeholder={form.backups.length >= 3 ? t.backupsFull : t.backupsPlaceholder}
              disabled={form.backups.length >= 3}
              spellCheck={false}
            />
            <button className="mini" onClick={addBackup} disabled={!backupInput.trim()}>
              {t.add}
            </button>
          </label>
          {form.backups.length > 0 && (
            <div className="pills backups">
              {form.backups.map((m, i) => (
                <button
                  key={m}
                  className="pill"
                  title={t.remove}
                  onClick={() => setForm({ ...form, backups: form.backups.filter((b) => b !== m) })}
                >
                  {i + 1}. {m} ✕
                </button>
              ))}
            </div>
          )}
          <div className="hint">
            {form.hint(t)}. {t.encrypted}
          </div>
          {status && <div className={`form-status ${status.ok ? "ok" : "bad"}`}>{status.text}</div>}
          <div className="form-actions">
            <button className="pill" disabled={working} onClick={() => void loadModels()}>
              {t.loadModels}
            </button>
            <span className="spacer" />
            {!setupNeeded && (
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
            )}
            <button className="pill primary" disabled={working} onClick={() => void save()}>
              {working ? "…" : t.testSave}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Green: answered (with its speed); amber: key refused or missing; red: can't be reached. */
function HealthDot({ health }: { health?: ProviderHealth }) {
  const t = useT();
  if (!health || health.state === "unknown") return <span className="health-dot" />;
  const title =
    health.state === "ok"
      ? t.health.ok(health.ms ?? 0)
      : health.state === "nokey"
        ? t.noKey
        : `${t.health[health.state]}${health.message ? `: ${health.message}` : ""}`;
  return <span className={`health-dot ${health.state}`} title={title} aria-label={title} />;
}
