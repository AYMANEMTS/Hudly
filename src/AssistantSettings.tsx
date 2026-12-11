// Settings → Assistant: the assistant's name, who it talks to, its personality and the
// language it answers in. Saved per PC by the core (settings.json) and used in every prompt.

import { useEffect, useState } from "react";
import { type ClientMessage, LANGUAGES, type Persona, PERSONALITIES } from "../shared/protocol";
import { answerLangLabel, useT } from "./i18n";

export function AssistantSettings(props: { persona: Persona; send: (msg: ClientMessage) => void }) {
  const { persona, send } = props;
  const t = useT();
  const [draft, setDraft] = useState(persona);
  const [saved, setSaved] = useState(false);

  // Saved (here or elsewhere): show what the core has now.
  const current = JSON.stringify(persona);
  useEffect(() => {
    setDraft(persona);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  // Pills save at once; text fields wait for Save, so a half-typed name never reaches a prompt.
  const pick = (patch: Partial<Persona>) => {
    setDraft((d) => ({ ...d, ...patch }));
    send({ type: "setPersona", persona: patch });
  };

  const textChanged =
    draft.assistantName !== persona.assistantName ||
    draft.userName !== persona.userName ||
    draft.userAbout !== persona.userAbout ||
    draft.personalityNote !== persona.personalityNote;

  const saveText = () => {
    if (!draft.assistantName.trim()) return;
    send({
      type: "setPersona",
      persona: {
        assistantName: draft.assistantName,
        userName: draft.userName,
        userAbout: draft.userAbout,
        personalityNote: draft.personalityNote,
      },
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  const field = (label: string, key: "assistantName" | "userName" | "userAbout", placeholder: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        value={draft[key]}
        placeholder={placeholder}
        maxLength={key === "userAbout" ? 200 : 40}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        onKeyDown={(e) => e.key === "Enter" && saveText()}
      />
    </label>
  );

  return (
    <>
      <div className="section">{t.assistant}</div>
      <div className="assistant">
        {field(t.name, "assistantName", "Hudly")}
        {field(t.you, "userName", t.yourName)}
        {field(t.aboutYou, "userAbout", t.aboutPlaceholder)}

        <div className="sub">{t.personality}</div>
        <div className="pills">
          {PERSONALITIES.map((p) => (
            <button
              key={p.id}
              className={`pill ${p.id === draft.personality ? "active" : ""}`}
              title={t.personalities[p.id].hint}
              aria-label={t.personalities[p.id].label}
              onClick={() => pick({ personality: p.id })}
            >
              {t.personalities[p.id].label}
            </button>
          ))}
        </div>
        <textarea
          className="note"
          rows={2}
          value={draft.personalityNote}
          maxLength={600}
          placeholder={t.wishesPlaceholder}
          onChange={(e) => setDraft({ ...draft, personalityNote: e.target.value })}
        />

        <div className="sub">{t.answerLanguage}</div>
        <div className="pills">
          {LANGUAGES.map((l) => (
            <button
              key={l.id}
              className={`pill ${l.id === draft.language ? "active" : ""}`}
              title={l.id === "auto" ? t.autoHint : undefined}
              onClick={() => pick({ language: l.id })}
            >
              {answerLangLabel(t, l.id, l.label)}
            </button>
          ))}
        </div>
        {draft.language === "ar" && <div className="hint">{t.arabicVoiceHint}</div>}

        {(textChanged || saved) && (
          <div className="form-actions">
            {saved && <span className="form-status ok">{t.saved}</span>}
            <span className="spacer" />
            {textChanged && (
              <button className="pill primary" disabled={!draft.assistantName.trim()} onClick={saveText}>
                {t.save}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
