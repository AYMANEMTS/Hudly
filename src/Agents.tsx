// Agents view (Ctrl+J): coding tasks handed to Claude Code or Codex. While one runs, its steps
// stream in; when it ends, its answer, the files it changed and the full diff are shown.
// The assistant starts jobs (agent_run, after the user confirms the task); this view follows them.

import { useEffect, useState } from "react";
import type { AgentJobInfo, AgentKind, ClientMessage } from "../shared/protocol";
import { useT } from "./i18n";
import { Answer } from "./markdown";

const NAMES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex" };

function elapsed(job: AgentJobInfo, now: number): string {
  const end = job.endedAt ? Date.parse(job.endedAt) : now;
  const s = Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`;
}

/** Colors a unified diff by line, without parsing it any further. */
function Diff({ text }: { text: string }) {
  return (
    <pre className="diff" dir="ltr">
      {text.split("\n").map((line, i) => {
        const cls = line.startsWith("diff --git")
          ? "file"
          : line.startsWith("@@")
            ? "hunk"
            : line.startsWith("+") && !line.startsWith("+++")
              ? "add"
              : line.startsWith("-") && !line.startsWith("---")
                ? "del"
                : "";
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

function Job(props: { job: AgentJobInfo; now: number; diff: string | undefined; send: (msg: ClientMessage) => void }) {
  const { job, now, diff, send } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const running = job.state === "running";

  const toggleDiff = () => {
    if (!open && diff === undefined) send({ type: "getAgentDiff", id: job.id });
    setOpen(!open);
  };

  return (
    <div className={`agent-job ${job.state}`}>
      <div className="agent-head">
        <span className={`health-dot ${running ? "busy" : job.state === "done" ? "ok" : "down"}`} />
        <span className="agent-title">
          {NAMES[job.agent]} · {job.project}
        </span>
        <span className="agent-meta">
          {t.agentStates[job.state]} · {elapsed(job, now)}
          {job.cost ? ` · $${job.cost.toFixed(2)}` : ""}
        </span>
      </div>
      <div className="agent-task" dir="auto">
        {job.task}
      </div>

      {running && (
        <div className="agent-steps" dir="ltr">
          {job.steps.length ? (
            job.steps.slice(-5).map((s, i) => <div key={i}>{s.text}</div>)
          ) : (
            <div>{t.agentStarting}</div>
          )}
        </div>
      )}

      {job.error && <div className="form-status bad agent-error">{job.error}</div>}
      {!running && job.summary && (
        <div className="md agent-summary" dir="auto">
          <Answer text={job.summary} />
        </div>
      )}
      {!running && (
        <div className="agent-files" dir="ltr">
          {job.files.length === 0 && (
            <div className="muted" dir="auto">
              {t.agentNoChange}
            </div>
          )}
          {job.files.map((f) => (
            <div key={f.path} className="agent-file">
              <span className="agent-path">{f.path}</span>
              {f.added < 0 ? (
                <span className="muted">bin</span>
              ) : (
                <>
                  <span className="add">+{f.added}</span>
                  <span className="del">−{f.removed}</span>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="form-actions">
        <span className="spacer" />
        {running && (
          <button className="pill danger" onClick={() => send({ type: "stopAgent", id: job.id })}>
            {t.agentStop}
          </button>
        )}
        {!running && job.files.length > 0 && (
          <>
            {open && diff && (
              <button
                className="pill"
                onClick={() => {
                  void navigator.clipboard.writeText(diff);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? t.copied : t.copyDiff}
              </button>
            )}
            <button className="pill" onClick={toggleDiff}>
              {open ? t.hideDiff : t.showDiff}
            </button>
          </>
        )}
      </div>
      {open && (diff === undefined ? <div className="muted agent-loading">…</div> : <Diff text={diff} />)}
    </div>
  );
}

export function Agents(props: {
  jobs: AgentJobInfo[];
  found: Record<AgentKind, string | null> | null;
  diffs: Record<string, string>;
  send: (msg: ClientMessage) => void;
}) {
  const { jobs, found, diffs, send } = props;
  const t = useT();
  const [now, setNow] = useState(Date.now());
  const anyRunning = jobs.some((j) => j.state === "running");

  // The elapsed time of a running job ticks every second.
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  const none = found && !found.claude && !found.codex;

  return (
    <div className="agents">
      {none && <div className="form-status bad agents-note">{t.agentsNone}</div>}
      {jobs.length === 0 && !none && <div className="muted empty">{t.agentsEmpty}</div>}
      {jobs.map((job) => (
        <Job key={job.id} job={job} now={now} diff={diffs[job.id]} send={send} />
      ))}
      {jobs.some((j) => j.state !== "running") && (
        <div className="form-actions agents-clear">
          <span className="spacer" />
          <button className="pill" onClick={() => send({ type: "clearAgents" })}>
            {t.clearFinished}
          </button>
        </div>
      )}
    </div>
  );
}

/** Settings → Work: where Claude Code and Codex are. Empty = found by itself. */
export function AgentPaths(props: {
  found: Record<AgentKind, string | null> | null;
  send: (msg: ClientMessage) => void;
}) {
  const { found, send } = props;
  const t = useT();
  const [draft, setDraft] = useState<Record<AgentKind, string>>({ claude: "", codex: "" });
  const kinds: AgentKind[] = ["claude", "codex"];

  return (
    <>
      <div className="sub">{t.agentPaths}</div>
      {kinds.map((kind) => (
        <label key={kind} className="field">
          <span>{NAMES[kind]}</span>
          <input
            dir="ltr"
            value={draft[kind]}
            placeholder={found?.[kind] ?? t.agentMissing}
            onChange={(e) => setDraft({ ...draft, [kind]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              send({ type: "setAgentPath", agent: kind, path: draft[kind].trim() || null });
              setDraft({ ...draft, [kind]: "" });
            }}
          />
        </label>
      ))}
      <div className="hint">{t.agentPathHint}</div>
    </>
  );
}
