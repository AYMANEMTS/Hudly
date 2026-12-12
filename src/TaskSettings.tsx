// Settings → Tasks: the assistant does four jobs, and each can use a different provider and model.
// Chat (thinks and acts), Listen (voice → text), Speak (text → voice). A user can chat with
// Claude, listen with Groq's Whisper and speak with OpenAI, or keep the free Windows voice.
// See (screen vision) reads screenshots; by default it is the chat model itself.

import { useEffect, useState } from "react";
import type { ClientMessage, ProviderInfo, ServerMessage, Tasks } from "../shared/protocol";
import type { AskCore } from "./AiSettings";
import { useT } from "./i18n";

type Check = Extract<ServerMessage, { type: "providerCheck" }>;
type TaskName = keyof Tasks;

const TASKS: TaskName[] = ["chat", "listen", "speak", "see"];

/** Model names that look made for each job, listed first in the suggestions. */
const LOOKS_LIKE: Record<TaskName, RegExp> = {
  chat: /^(?!.*(whisper|transcri|tts|speech|embed|dall|image|moderation)).*/i,
  listen: /whisper|transcri|stt|audio|auto/i,
  speak: /tts|speech|voice|audio|auto/i,
  see: /vision|vl\b|4o|4\.1|gpt-5|gemini|claude|llava|pixtral|llama-?4|gemma-?3|image/i,
};

/** "off" / "windows" / "chat" (same as chat) / a provider id, plus the model when it is a provider. */
interface Draft {
  pick: string;
  model: string;
}

const toDraft = (c: Tasks[TaskName]): Draft =>
  typeof c === "object" ? { pick: c.provider, model: c.model } : { pick: c, model: "" };
const same = (a: Draft, b: Draft) => a.pick === b.pick && (a.model === b.model || !isProvider(a.pick));
const isProvider = (pick: string) => pick !== "off" && pick !== "windows" && pick !== "chat";

export function TaskSettings(props: {
  providers: ProviderInfo[];
  tasks: Tasks;
  ask: AskCore;
  send: (msg: ClientMessage) => void;
}) {
  const { providers, tasks, ask, send } = props;
  const t = useT();
  const [drafts, setDrafts] = useState(() => ({
    chat: toDraft(tasks.chat),
    listen: toDraft(tasks.listen),
    speak: toDraft(tasks.speak),
    see: toDraft(tasks.see),
  }));
  // Model lists per provider, loaded once when a provider is picked.
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState<string | null>(null);
  const [note, setNote] = useState<{ task: TaskName; ok: boolean; text: string } | null>(null);

  // Saved elsewhere (another window, or a provider removed): show the real choice again.
  const saved = JSON.stringify(tasks);
  useEffect(() => {
    setDrafts({
      chat: toDraft(tasks.chat),
      listen: toDraft(tasks.listen),
      speak: toDraft(tasks.speak),
      see: toDraft(tasks.see),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  const ready = providers.filter((p) => p.ready);
  // Voice jobs need the OpenAI-style /audio endpoints.
  const voiceCapable = ready.filter((p) => p.type === "openai-compatible");

  const loadModels = async (id: string): Promise<string[]> => {
    if (models[id]) return models[id];
    const p = providers.find((x) => x.id === id);
    if (!p?.baseUrl) return [];
    setLoading(id);
    const r = await ask<Check>({ type: "checkProvider", reqId: crypto.randomUUID(), id, baseUrl: p.baseUrl });
    setLoading(null);
    setModels((m) => ({ ...m, [id]: r.models }));
    return r.models;
  };

  const pick = async (task: TaskName, value: string) => {
    setNote(null);
    if (!isProvider(value)) return setDrafts((d) => ({ ...d, [task]: { pick: value, model: "" } }));
    const current = toDraft(tasks[task]);
    // Keep the saved model when going back to the same provider; else guess one that fits the job.
    let model =
      current.pick === value
        ? current.model
        : task === "chat" || task === "see"
          ? (providers.find((p) => p.id === value)?.model ?? "")
          : "";
    setDrafts((d) => ({ ...d, [task]: { pick: value, model } }));
    const list = await loadModels(value);
    if (!model) {
      model = list.find((m) => m !== "auto" && LOOKS_LIKE[task].test(m)) ?? (list.includes("auto") ? "auto" : "");
      setDrafts((d) => (d[task].pick === value && !d[task].model ? { ...d, [task]: { pick: value, model } } : d));
    }
  };

  const save = (task: TaskName) => {
    const d = drafts[task];
    if (isProvider(d.pick) && !d.model.trim()) return setNote({ task, ok: false, text: t.pickModel });
    send({
      type: "setTask",
      task,
      choice: isProvider(d.pick) ? { provider: d.pick, model: d.model.trim() } : (d.pick as "off" | "windows" | "chat"),
    });
    setNote({ task, ok: true, text: t.saved });
  };

  return (
    <>
      <div className="section">{t.tasks}</div>
      {TASKS.map((name) => {
        const { label, hint } = t.task[name];
        const d = drafts[name];
        const options = name === "chat" ? ready : voiceCapable;
        const list = isProvider(d.pick) ? (models[d.pick] ?? []) : [];
        const sorted = [
          ...list.filter((m) => LOOKS_LIKE[name].test(m)),
          ...list.filter((m) => !LOOKS_LIKE[name].test(m)),
        ];
        const changed = !same(d, toDraft(tasks[name]));
        return (
          <div key={name} className="task">
            <div className="task-head">
              <span className="row-label">{label}</span>
              <span className="keys">{hint}</span>
            </div>
            <div className="task-pick">
              <select value={d.pick} onChange={(e) => void pick(name, e.target.value)}>
                {name === "speak" && <option value="windows">{t.windowsVoice}</option>}
                {name === "see" && <option value="chat">{t.sameAsChat}</option>}
                {name !== "chat" && <option value="off">{t.off}</option>}
                {/* A saved provider that lost its key still shows, so the select never lies. */}
                {isProvider(d.pick) && !options.some((p) => p.id === d.pick) && (
                  <option value={d.pick}>
                    {d.pick} {t.noKeyTag}
                  </option>
                )}
                {options.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {isProvider(d.pick) && (
                <>
                  <input
                    value={d.model}
                    list={`models-${name}`}
                    placeholder={loading === d.pick ? t.loadingModels : t.model}
                    spellCheck={false}
                    onChange={(e) => setDrafts((x) => ({ ...x, [name]: { ...x[name], model: e.target.value } }))}
                    onKeyDown={(e) => e.key === "Enter" && save(name)}
                  />
                  <datalist id={`models-${name}`}>
                    {sorted.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </>
              )}
              {changed && (
                <button className="pill primary" onClick={() => save(name)}>
                  {t.save}
                </button>
              )}
            </div>
            {note?.task === name && <div className={`form-status ${note.ok ? "ok" : "bad"}`}>{note.text}</div>}
          </div>
        );
      })}
      {voiceCapable.length === 0 && <div className="hint">{t.voiceNeeds}</div>}
    </>
  );
}
