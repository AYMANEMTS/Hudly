import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentJobInfo,
  AgentKind,
  AuditEntry,
  ClientMessage,
  McpServerInfo,
  MemoryItem,
  ProviderHealth,
  ReplyUsage,
  SearchResult,
  SelectedText,
  SelectionAction,
  ServerMessage,
  SessionSummary,
  UsageReport,
} from "../shared/protocol";
import { SELECTION_ACTIONS } from "../shared/protocol";
import { usageLine, UsageSettings } from "./UsageSettings";
import { History } from "./History";
import { matchScore } from "../shared/match";
import { Launcher, type LauncherRow } from "./Launcher";
import { AiSettings, type AskCore } from "./AiSettings";
import { TaskSettings } from "./TaskSettings";
import { AssistantSettings } from "./AssistantSettings";
import { dueLabel, MemorySettings } from "./MemorySettings";
import { PermissionSettings } from "./PermissionSettings";
import { McpSettings } from "./McpSettings";
import { AgentPaths, Agents } from "./Agents";
import { I18n, loadUiLang, saveUiLang, STRINGS, type UiLang, UI_LANGS } from "./i18n";
import { SpeechPlayer } from "./audio";
import { connectCore, hideWindow, onSelectionHotkey, onVoiceHotkey, setWindowHeight, showWindow } from "./core";
import { Recorder } from "./voice";
import { Answer } from "./markdown";
import "./App.css";

interface Confirmation {
  callId: string;
  title: string;
  detail: string;
  state: "pending" | "approved" | "refused";
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: string[];
  /** Question about text selected in another app: the start of that text, shown under it. */
  quote?: string;
  /** Answer that can replace the selection in that window (Fix, Translate, Reply and follow-ups). */
  pasteTo?: number;
  /** Pictures a tool sent to the AI (screen vision). Not saved: they stay in this window only. */
  images?: { jpeg: string; caption: string }[];
  confirms?: Confirmation[];
  voice?: boolean;
  error?: string;
  model?: string;
  /** Tokens (and cost when known) of this answer, when the AI reported them. */
  usage?: ReplyUsage;
  streaming?: boolean;
  /** VOX on: keep the text hidden until the voice starts, so both begin together. */
  hold?: boolean;
}

type HudState = "offline" | "standby" | "listening" | "thinking" | "working" | "speaking" | "alert";

/** If the voice is slow or fails, show the text anyway after this long. */
const HOLD_MAX_MS = 7000;
/** The window never grows past this; longer content scrolls inside the panel. */
const MAX_HEIGHT = 640;

type ReadyInfo = Extract<ServerMessage, { type: "ready" }>;

const STORAGE_KEY = "hudly.chat.v2";

/** When a turn ends, any card still waiting was not run. */
const settle = (confirms?: Confirmation[]) =>
  confirms?.map((c) => (c.state === "pending" ? { ...c, state: "refused" as const } : c));

function loadChat(): { messages: ChatMessage[]; sessionId: string | null } {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved) {
      const messages = (saved.messages as ChatMessage[]).map((m) => ({
        ...m,
        streaming: false,
        hold: false,
        confirms: settle(m.confirms),
      }));
      return { messages, sessionId: saved.sessionId ?? null };
    }
  } catch {
    /* ignore corrupt storage */
  }
  return { messages: [], sessionId: null };
}

// --- icons (thin line, like the launcher look) --------------------------------
const Icon = ({ children, size = 20 }: { children: ReactNode; size?: number }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {children}
  </svg>
);
const MicIcon = () => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </Icon>
);
const StopIcon = () => (
  <Icon size={16}>
    <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" />
  </Icon>
);
const FolderIcon = () => (
  <Icon>
    <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
  </Icon>
);
const AppsIcon = () => (
  <Icon>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
  </Icon>
);
const ChipIcon = () => (
  <Icon>
    <rect x="6" y="6" width="12" height="12" rx="2" />
    <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
    <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
  </Icon>
);
const ClipIcon = () => (
  <Icon>
    <rect x="5" y="4.5" width="14" height="16.5" rx="2" />
    <path d="M9 4.5V3.5h6v1M9 10h6M9 14h4" />
  </Icon>
);
const CalendarIcon = () => (
  <Icon>
    <rect x="4" y="5" width="16" height="15" rx="2" />
    <path d="M4 10h16M9 3v4M15 3v4" />
  </Icon>
);

const ScreenIcon = () => (
  <Icon>
    <rect x="3.5" y="4.5" width="17" height="12" rx="1.8" />
    <path d="M9 20h6M12 16.5V20" />
  </Icon>
);
// Hands-free listening (wake word): mic level that counts as speech, and how long to wait.
const SPEECH_LEVEL = 0.25;
const NO_SPEECH_MS = 6000;
const END_SILENCE_MS = 1300;
const MAX_HANDS_FREE_MS = 20_000;

/** A short soft tone: "I'm listening" after the wake word (silent if audio is not unlocked yet). */
function chime(): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
    osc.onended = () => void ctx.close();
  } catch {
    // no audio: the window and the red light still show it is listening
  }
}

/** An answer to paste back: a lone code block loses its fences (Fix on code answers in one block). */
function pasteable(text: string): string {
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text.trim());
  return fenced && !fenced[1].includes("```") ? fenced[1] : text.trim();
}

// Selected-text actions: explain (a question bubble), fix (a check), translate (two letters), reply (an arrow).
const SelectionIcon = ({ action }: { action: SelectionAction }) => (
  <Icon>
    {action === "explain" && (
      <>
        <path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-7l-4 3v-3H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z" />
        <path d="M10.2 9.3a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.3M12 14.2v.1" />
      </>
    )}
    {action === "fix" && <path d="M5 12.5l4.5 4.5L19 7.5" />}
    {action === "translate" && (
      <path d="M4 6h8M8 4v2M5.5 6c.5 3 2.6 5.3 5.5 6.5M10.5 6c-.6 3.3-2.8 5.8-6 7M12 20l4-9 4 9M13.4 17h5.2" />
    )}
    {action === "reply" && <path d="M10 7l-5 5 5 5M5 12h9a5 5 0 0 1 5 5v1" />}
  </Icon>
);
const AgentIcon = () => (
  <Icon>
    <path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
  </Icon>
);
const HistoryIcon = () => (
  <Icon>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5" />
    <path d="M3.5 4v4.5H8M12 7.5V12l3 2" />
  </Icon>
);
const GearIcon = () => (
  <Icon>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </Icon>
);
const SpeakerIcon = ({ on }: { on: boolean }) => (
  <Icon size={15}>
    <path d="M4 9.5h3l4.5-4v13L7 14.5H4z" />
    {on ? <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /> : <path d="M16 9.5l5 5M21 9.5l-5 5" />}
  </Icon>
);

interface MenuItem {
  label: string;
  icon: ReactNode;
  keys: string;
  run: () => void;
}

export default function App() {
  const [{ messages, sessionId }, setChat] = useState(loadChat);
  const [status, setStatus] = useState<"connecting" | "online" | "offline">("connecting");
  const [info, setInfo] = useState<ReadyInfo | null>(null);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // Selection hotkey: the text copied from another app, waiting for an action or a question.
  const [selection, setSelection] = useState<(SelectedText & { hwnd: number }) | null>(null);
  const selectionSeq = useRef(0);
  const selectionHwnd = useRef(0);
  // The window a Fix / Translate / Reply chat can paste its answers into (until New chat).
  const pasteTarget = useRef<number | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  // Past chats: the list is loaded when the History view opens and as the user types a filter.
  const [showHistory, setShowHistory] = useState(false);
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [historySel, setHistorySel] = useState(0);
  const historySeq = useRef(0);
  const [showSettings, setShowSettings] = useState(false);
  const [recording, setRecording] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [selected, setSelected] = useState(0);
  const [memory, setMemory] = useState<MemoryItem[]>([]);
  // Activity log: loaded only when the user asks for it in Settings.
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [mcp, setMcp] = useState<McpServerInfo[]>([]);
  // Agents view (Ctrl+J): Claude Code / Codex jobs, and the diffs fetched so far.
  const [showAgents, setShowAgents] = useState(false);
  const [agentJobs, setAgentJobs] = useState<AgentJobInfo[]>([]);
  const [agentsFound, setAgentsFound] = useState<Record<AgentKind, string | null> | null>(null);
  const [agentDiffs, setAgentDiffs] = useState<Record<string, string>>({});
  const agentStates = useRef<Record<string, string>>({});
  // Can each AI be reached? Checked once at start (to warn early) and whenever Settings opens.
  const [health, setHealth] = useState<Record<string, ProviderHealth>>({});
  const startupCheck = useRef(true);
  // Launcher: local results for what is typed, and which row Enter runs.
  const [results, setResults] = useState<SearchResult[]>([]);
  const [launchSel, setLaunchSel] = useState(0);
  const searchSeq = useRef(0);
  // Re-checks once a minute which reminders are due.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const dueReminders = memory.filter((m) => m.due && Date.parse(m.due) <= now);
  // VOX: the assistant reads its answers aloud (typed or spoken questions). Saved between launches.
  const [vox, setVox] = useState(() => localStorage.getItem("hudly.vox") !== "off");
  // The app's own language (Settings → App language), saved on this PC.
  const [uiLang, setUiLang] = useState<UiLang>(loadUiLang);
  const t = STRINGS[uiLang];
  // For callbacks made once (connection, recorder) that must still use the current language.
  const tRef = useRef(t);
  tRef.current = t;
  const changeUiLang = (lang: UiLang) => {
    saveUiLang(lang);
    setUiLang(lang);
    core.current?.send({ type: "setUiLang", lang });
  };
  const uiLangRef = useRef(uiLang);
  uiLangRef.current = uiLang;

  const core = useRef<ReturnType<typeof connectCore> | null>(null);
  const recorder = useRef(new Recorder());
  const player = useRef(new SpeechPlayer());
  const rootRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Latest values for callbacks registered once (voice hotkey).
  const live = useRef({
    sessionId,
    busy: false,
    busyId: "",
    vox,
    provider: "",
    providerLabel: "",
    selectionHotkey: "",
  });

  const busy = messages.find((m) => m.streaming);
  const name = info?.assistantName ?? "Hudly";
  live.current = {
    sessionId,
    busy: busy !== undefined,
    busyId: busy?.id ?? "",
    vox,
    provider: info?.provider ?? "",
    providerLabel: info?.providers.find((p) => p.id === info.provider)?.label ?? "",
    selectionHotkey: info?.selectionHotkey ?? "",
  };

  const toggleVox = () => {
    if (vox) player.current.stop();
    localStorage.setItem("hudly.vox", vox ? "off" : "on");
    setVox(!vox);
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const waitingConfirm = lastAssistant?.confirms?.some((c) => c.state === "pending") ?? false;

  const hudState: HudState =
    status !== "online"
      ? "offline"
      : recording
        ? "listening"
        : waitingConfirm
          ? "alert"
          : speaking
            ? "speaking"
            : busy && busy.tools.length > 0 && !busy.text
              ? "working"
              : busy || messages.some((m) => m.hold && m.text)
                ? "thinking"
                : "standby";
  const activity = hudState === "working" && busy ? busy.tools[busy.tools.length - 1] : undefined;

  const patch = useCallback((id: string, fn: (m: ChatMessage) => ChatMessage) => {
    setChat((c) => ({ ...c, messages: c.messages.map((m) => (m.id === id ? fn(m) : m)) }));
  }, []);

  // --- connection -----------------------------------------------------------
  // Settings requests that wait for an answer (check / save an AI provider), by reqId.
  const pendingReq = useRef(new Map<string, (msg: ServerMessage) => void>());
  const ask: AskCore = useCallback(
    (msg) =>
      new Promise((resolve) => {
        pendingReq.current.set(msg.reqId, resolve as (m: ServerMessage) => void);
        if (!core.current?.send(msg)) {
          pendingReq.current.delete(msg.reqId);
          const offline = { reqId: msg.reqId, ok: false, message: tRef.current.offline, models: [] };
          const type =
            msg.type === "saveProvider"
              ? "providerSaved"
              : msg.type === "saveMcp" || msg.type === "importMcp"
                ? "mcpSaved"
                : "providerCheck";
          resolve({ ...offline, type } as never);
        }
      }),
    [],
  );
  const sendCore = useCallback((msg: ClientMessage) => void core.current?.send(msg), []);

  const holdTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const release = useCallback(
    (id: string | null) => {
      if (!id) return;
      clearTimeout(holdTimers.current.get(id));
      holdTimers.current.delete(id);
      patch(id, (m) => (m.hold ? { ...m, hold: false } : m));
    },
    [patch],
  );
  /** First text of a held answer: start the safety timer. */
  const armHold = useCallback(
    (id: string) => {
      if (!holdTimers.current.has(id))
        holdTimers.current.set(
          id,
          setTimeout(() => release(id), HOLD_MAX_MS),
        );
    },
    [release],
  );

  useEffect(() => {
    player.current.onChange = setSpeaking;
    player.current.onStart = release;
    core.current = connectCore((msg) => {
      switch (msg.type) {
        case "ready":
          setInfo(msg);
          // The core's own messages (errors, status lines) follow the app language.
          core.current?.send({ type: "setUiLang", lang: uiLangRef.current });
          if (startupCheck.current) core.current?.send({ type: "checkHealth" });
          // Connected (or settings changed): make sure the memory list is current.
          core.current?.send({ type: "getMemory" });
          core.current?.send({ type: "getMcp" });
          core.current?.send({ type: "getAgents" });
          player.current.pitch = msg.voice?.pitch ?? 1;
          break;
        case "transcript":
          patch(`${msg.id}-u`, (m) => ({ ...m, text: msg.text }));
          break;
        case "delta":
          armHold(msg.id);
          patch(msg.id, (m) => ({ ...m, text: m.text + msg.text }));
          break;
        case "tool":
          patch(msg.id, (m) => ({ ...m, tools: [...m.tools, msg.name] }));
          break;
        case "selection": {
          if (msg.reqId !== selectionSeq.current) break;
          showWindow();
          const text = msg.text.trim() ? msg.text : "";
          if (msg.error) setNotice(msg.error);
          else if (!text) setNotice(tRef.current.noSelection(live.current.selectionHotkey));
          else {
            setNotice(null);
            setSelection({ text, app: msg.app, hwnd: selectionHwnd.current });
            // A fresh chat for the selection (unless an answer is still coming).
            if (!live.current.busy) {
              setChat({ messages: [], sessionId: null });
              pasteTarget.current = null;
            }
            setShowAgents(false);
            setShowLog(false);
            setShowHistory(false);
            setShowSettings(false);
            setSelected(0);
            inputRef.current?.focus();
          }
          break;
        }
        case "wakeState":
          setInfo((i) => (i ? { ...i, wake: msg.wake } : i));
          break;
        case "wake":
          // "Hey Hudly": come up and listen for the question (this also stops an answer: barge-in).
          if (recorder.current.active) break;
          showWindow();
          chime();
          void startRecordingRef.current(true);
          break;
        case "pasted":
          if (!msg.ok) {
            showWindow();
            setNotice(msg.message ?? "");
          }
          break;
        case "image":
          patch(msg.id, (m) => ({ ...m, images: [...(m.images ?? []), { jpeg: msg.jpeg, caption: msg.caption }] }));
          break;
        case "confirm":
          showWindow();
          patch(msg.id, (m) => ({
            ...m,
            confirms: [
              ...(m.confirms ?? []),
              { callId: msg.callId, title: msg.title, detail: msg.detail, state: "pending" },
            ],
          }));
          break;
        case "speech":
          player.current.enqueue(msg.id, msg.audio, msg.last);
          // Voice finished or skipped (e.g. Arabic script): nothing more to wait for.
          if (msg.last) setTimeout(() => !player.current.speaking && release(msg.id), 300);
          break;
        case "done":
          patch(msg.id, (m) => ({
            ...m,
            streaming: false,
            model: msg.model,
            usage: msg.usage,
            confirms: settle(m.confirms),
          }));
          setChat((c) => ({ ...c, sessionId: msg.sessionId }));
          break;
        case "error":
          if (msg.id) {
            release(msg.id);
            patch(msg.id, (m) => ({ ...m, streaming: false, error: msg.message, confirms: settle(m.confirms) }));
            // A voice message that never got a transcript leaves an empty line.
            setChat((c) => ({ ...c, messages: c.messages.filter((m) => !(m.id === `${msg.id}-u` && !m.text)) }));
          } else setNotice(msg.message);
          break;
        case "memory":
          setMemory(msg.items);
          break;
        case "mcp":
          setMcp(msg.servers);
          break;
        case "agents": {
          // A job that just started shows the Agents view; one that just ended brings the window up.
          const before = agentStates.current;
          const started = msg.jobs.some((j) => j.state === "running" && !before[j.id]);
          const ended = msg.jobs.some((j) => j.state !== "running" && before[j.id] === "running");
          agentStates.current = Object.fromEntries(msg.jobs.map((j) => [j.id, j.state]));
          setAgentJobs(msg.jobs);
          setAgentsFound(msg.found);
          if (started) {
            setShowSettings(false);
            setShowHistory(false);
            setShowLog(false);
            setShowAgents(true);
          }
          if (ended) showWindow();
          break;
        }
        case "agentDiff":
          setAgentDiffs((d) => ({ ...d, [msg.id]: msg.diff }));
          break;
        case "audit":
          setAudit(msg.entries);
          break;
        case "health": {
          setHealth(msg.results);
          // At start only: say it now rather than after the first question times out.
          if (!startupCheck.current) break;
          startupCheck.current = false;
          const active = live.current.provider;
          const h = msg.results[active];
          if (h && (h.state === "down" || h.state === "key"))
            setNotice(tRef.current.aiDown(live.current.providerLabel || active, h.message ?? ""));
          break;
        }
        case "usage":
          setUsage(msg.report);
          break;
        case "sessions":
          if (msg.reqId === historySeq.current) setSessions(msg.items);
          break;
        case "session":
          if (!msg.messages) {
            setNotice(tRef.current.noChatsFound);
            break;
          }
          player.current.stop();
          setChat({
            // Continue it on the active AI: all openai-compatible providers share these files.
            sessionId: `${live.current.provider}:${msg.id}`,
            messages: msg.messages.map((m, i) => ({ id: `h${i}-${msg.id}`, role: m.role, text: m.text, tools: [] })),
          });
          setShowHistory(false);
          setShowLog(true);
          break;
        case "searchResults":
          // Answers to older keystrokes arrive late: keep only the newest.
          if (msg.reqId === searchSeq.current) setResults(msg.results);
          break;
        case "providerCheck":
        case "providerSaved":
        case "mcpSaved":
          pendingReq.current.get(msg.reqId)?.(msg);
          pendingReq.current.delete(msg.reqId);
          break;
      }
    }, setStatus);
    return () => core.current?.close();
  }, [patch, release, armHold]);

  // --- persistence, scroll, window ------------------------------------------
  useEffect(() => {
    // Screenshots are not kept on disk: they can show anything.
    // Window handles mean nothing after a restart (and could point at another window).
    const light = messages.map((m) => (m.images || m.pasteTo ? { ...m, images: undefined, pasteTo: undefined } : m));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ messages: light, sessionId }));
    feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight });
  }, [messages, sessionId, showLog]);

  // The window is exactly as tall as the launcher, so the empty space around it never
  // blocks clicks on the desktop behind.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => setWindowHeight(Math.min(MAX_HEIGHT, Math.ceil(el.getBoundingClientRect().height)));
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, []);

  // Any click or key press counts as the gesture that lets audio play.
  useEffect(() => {
    const unlock = () => player.current.unlock();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    const focus = () => inputRef.current?.focus();
    focus();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);

  // Live audio level → --lvl on the launcher, every frame, smoothed (drives the status light).
  useEffect(() => {
    let raf = 0;
    let smooth = 0;
    const tick = () => {
      const target = Math.max(recorder.current.level(), player.current.level());
      smooth += (target - smooth) * (target > smooth ? 0.5 : 0.12);
      rootRef.current?.style.setProperty("--lvl", smooth.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // --- sending --------------------------------------------------------------
  const startTurn = (userText: string, voice: boolean, extra?: { quote?: string; pasteTo?: number }) => {
    player.current.stop();
    setShowSettings(false);
    // A new question is answered in the chat, which may need a confirmation card.
    setShowAgents(false);
    const id = crypto.randomUUID();
    const hold = live.current.vox;
    setChat((c) => ({
      ...c,
      messages: [
        ...c.messages,
        { id: `${id}-u`, role: "user", text: userText, tools: [], voice, quote: extra?.quote },
        { id, role: "assistant", text: "", tools: [], streaming: true, hold, pasteTo: extra?.pasteTo },
      ],
    }));
    return id;
  };

  const send = (text: string, action?: SelectionAction) => {
    const trimmed = text.trim();
    if ((!trimmed && !action) || busy) return;
    // Text selected in another app goes with this message (then the card closes); answers that
    // rewrite it can be pasted back in its place, and so can the follow-ups in this chat.
    const sel = selection ? { text: selection.text, app: selection.app, action } : undefined;
    if (selection && action && action !== "explain") pasteTarget.current = selection.hwnd;
    const id = startTurn(trimmed || (action ? t.selection[action] : ""), false, {
      quote: sel ? sel.text.slice(0, 300) : undefined,
      pasteTo: pasteTarget.current ?? undefined,
    });
    setInput("");
    setSelection(null);
    if (!core.current?.send({ type: "chat", id, text: trimmed, sessionId, speak: vox, selection: sel })) {
      patch(id, (m) => ({ ...m, streaming: false, error: t.offline }));
    }
  };

  // --- voice ----------------------------------------------------------------
  // Hands-free (after the wake word): the recording ends by itself once the user stops talking.
  const watchSilence = () => {
    const started = performance.now();
    let heard = false;
    let quietSince = started;
    const timer = setInterval(() => {
      if (!recorder.current.active) return clearInterval(timer);
      const now = performance.now();
      if (recorder.current.level() > SPEECH_LEVEL) {
        heard = true;
        quietSince = now;
      }
      if (!heard && now - started > NO_SPEECH_MS) {
        clearInterval(timer);
        recorder.current.cancel();
        setRecording(false);
      } else if ((heard && now - quietSince > END_SILENCE_MS) || now - started > MAX_HANDS_FREE_MS) {
        clearInterval(timer);
        void stopRecordingRef.current();
      }
    }, 100);
  };

  const startRecording = useCallback(
    async (handsFree = false) => {
      if (recorder.current.active) return;
      // Barge-in: talking (the hotkey or the wake word) stops the answer being read or written.
      player.current.stop();
      if (live.current.busy && live.current.busyId) {
        core.current?.send({ type: "stop", id: live.current.busyId });
        patch(live.current.busyId, (m) => ({ ...m, streaming: false, hold: false }));
      }
      setNotice(null);
      try {
        await recorder.current.start();
        setRecording(true);
        if (handsFree) watchSilence();
      } catch (err) {
        setNotice(`${tRef.current.mic}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [patch],
  );

  const stopRecording = useCallback(async () => {
    if (!recorder.current.active) return;
    setRecording(false);
    const clip = await recorder.current.stop();
    if (!clip) return; // too short: a cancelled tap
    const id = startTurn("", true);
    const voiceMsg = {
      type: "voice" as const,
      id,
      audio: clip.wavBase64,
      sessionId: live.current.sessionId,
      speak: live.current.vox,
    };
    if (!core.current?.send(voiceMsg)) {
      patch(id, (m) => ({ ...m, streaming: false, error: tRef.current.offline }));
    }
  }, [patch]);
  // The WebSocket handler is made once: it reaches the current recorder functions through these.
  const startRecordingRef = useRef(startRecording);
  startRecordingRef.current = startRecording;
  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

  // Selection hotkey: the core copies the selected text from the window that was in front; the
  // window shows itself when the answer ("selection") comes back.
  useEffect(
    () =>
      onSelectionHotkey((hwnd) => {
        selectionHwnd.current = hwnd;
        const reqId = ++selectionSeq.current;
        if (!core.current?.send({ type: "grabSelection", reqId, hwnd })) {
          showWindow();
          setNotice(tRef.current.offline);
        }
      }),
    [],
  );

  const pasteBack = (m: ChatMessage) => {
    if (!m.pasteTo) return;
    hideWindow(); // the app gets the focus back, then the core pastes into it
    sendCore({ type: "pasteText", hwnd: m.pasteTo, text: pasteable(m.text) });
  };
  const copyAnswer = (m: ChatMessage) => {
    void navigator.clipboard.writeText(pasteable(m.text)).then(() => {
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((c) => (c === m.id ? null : c)), 1500);
    });
  };

  useEffect(
    () => onVoiceHotkey((action) => void (action === "start" ? startRecording() : stopRecording())),
    [startRecording, stopRecording],
  );

  // --- actions --------------------------------------------------------------
  const stop = () => {
    player.current.stop();
    if (busy) core.current?.send({ type: "stop", id: busy.id });
  };

  const newChat = () => {
    if (busy) return;
    player.current.stop();
    setChat({ messages: [], sessionId: null });
    setSelection(null);
    pasteTarget.current = null;
    setShowAgents(false);
    setShowLog(false);
    setShowHistory(false);
    setShowSettings(false);
    setSelected(0);
    inputRef.current?.focus();
  };

  const answerConfirm = (messageId: string, callId: string, approved: boolean) => {
    core.current?.send({ type: "confirm", callId, approved });
    patch(messageId, (m) => ({
      ...m,
      confirms: m.confirms?.map((c) => (c.callId === callId ? { ...c, state: approved ? "approved" : "refused" } : c)),
    }));
  };

  const setVoice = (change: { voice?: string; speed?: number; pitch?: number }) => {
    core.current?.send({ type: "setVoice", ...change });
  };

  // A reminder that just became due: show the window, and say it when the voice is on. Once per
  // reminder (kept in localStorage, so a restart does not announce the same one again).
  const dueKey = dueReminders.map((m) => m.id).join(",");
  useEffect(() => {
    const told = new Set<string>(JSON.parse(localStorage.getItem("hudly.reminded") ?? "[]"));
    const fresh = dueReminders.filter((m) => !told.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => told.add(m.id));
    // Keep only ids still in memory, so the list does not grow forever.
    const alive = new Set(memory.map((m) => m.id));
    localStorage.setItem("hudly.reminded", JSON.stringify([...told].filter((id) => alive.has(id))));
    showWindow();
    if (vox)
      core.current?.send({
        type: "say",
        id: `reminder-${Date.now()}`,
        text: `${t.reminder}: ${fresh.map((m) => m.text).join(". ")}`,
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dueKey]);

  const testVoice = () => {
    player.current.unlock();
    core.current?.send({ type: "say", id: `test-${Date.now()}`, text: t.testSentence(name) });
  };

  const toggleAgents = () => {
    setShowSettings(false);
    setShowLog(false);
    setShowHistory(false);
    setShowAgents((v) => !v);
  };
  const toggleLog = () => {
    setShowAgents(false);
    setShowSettings(false);
    setShowLog(false);
    setInput("");
    setSessions(null);
    setHistorySel(0);
    setShowHistory((v) => !v);
  };
  const toggleSettings = () => {
    setShowAgents(false);
    setShowLog(false);
    setShowHistory(false);
    setShowSettings((v) => !v);
  };

  // With selected text, the home menu is what to do with it (Ctrl+1…4).
  const selectionMenu: MenuItem[] = SELECTION_ACTIONS.map((a, i) => ({
    label: t.selection[a],
    icon: <SelectionIcon action={a} />,
    keys: String(i + 1),
    run: () => send("", a),
  }));
  // Home menu: quick questions plus the panels. Ctrl+1…6 or arrows + Enter.
  const homeMenu: MenuItem[] = [
    { label: t.menu.projects, icon: <FolderIcon />, keys: "1", run: () => send(t.ask.projects) },
    { label: t.menu.apps, icon: <AppsIcon />, keys: "2", run: () => send(t.ask.apps) },
    { label: t.menu.system, icon: <ChipIcon />, keys: "3", run: () => send(t.ask.system) },
    { label: t.menu.clipboard, icon: <ClipIcon />, keys: "4", run: () => send(t.ask.clipboard) },
    { label: t.menu.today, icon: <CalendarIcon />, keys: "5", run: () => send(t.ask.today) },
    { label: t.menu.screen, icon: <ScreenIcon />, keys: "6", run: () => send(t.ask.screen) },
    { label: t.menu.agents, icon: <AgentIcon />, keys: "J", run: toggleAgents },
    { label: t.menu.history, icon: <HistoryIcon />, keys: "L", run: toggleLog },
    { label: t.menu.settings, icon: <GearIcon />, keys: ",", run: toggleSettings },
  ];
  const menu = selection ? selectionMenu : homeMenu;

  // First run (or the active AI lost its key): nothing can answer, so go straight to Settings → AI.
  const setupNeeded = info !== null && !info.providers.find((p) => p.id === info.provider)?.ready;
  const view =
    showSettings || setupNeeded
      ? "settings"
      : showAgents
        ? "agents"
        : showHistory
          ? "history"
          : showLog
            ? "log"
            : messages.length
              ? "chat"
              : "home";

  // --- history --------------------------------------------------------------
  // The search bar filters the list while History is open.
  useEffect(() => {
    if (view !== "history") return;
    setHistorySel(0);
    const seq = ++historySeq.current;
    const timer = setTimeout(() => sendCore({ type: "listSessions", reqId: seq, query: input.trim() }), 120);
    return () => clearTimeout(timer);
  }, [view, input, sendCore]);

  const openSession = (item: SessionSummary) => {
    if (busy) return;
    setInput("");
    // The chat on screen has more (tool lines, confirmations) than the file: just show it.
    if (sessionId?.endsWith(`:${item.id}`)) {
      setShowHistory(false);
      setShowLog(true);
    } else sendCore({ type: "openSession", id: item.id });
  };

  const removeSession = (item: SessionSummary) => {
    sendCore({ type: "deleteSession", id: item.id });
    setSessions((list) => list?.filter((s) => s.id !== item.id) ?? null);
    if (sessionId?.endsWith(`:${item.id}`)) setChat({ messages: [], sessionId: null });
  };

  // --- launcher -------------------------------------------------------------
  const query = input.trim();
  // With selected text, typing is a question about it: no app or project results.
  const launcherOn = query !== "" && (view === "home" || view === "chat") && !busy && !selection;
  useEffect(() => {
    setLaunchSel(0);
    const seq = ++searchSeq.current;
    if (!launcherOn) return setResults([]);
    // A short pause so fast typing sends one search, not one per letter.
    const timer = setTimeout(() => sendCore({ type: "search", reqId: seq, query }), 60);
    return () => clearTimeout(timer);
  }, [query, launcherOn, sendCore]);

  const commands = [
    ...menu.map((m) => ({ label: m.label, icon: m.icon, run: m.run })),
    { label: t.newChatCmd, icon: <HistoryIcon />, run: newChat },
    { label: vox ? t.muteVoice : t.unmuteVoice, icon: <SpeakerIcon on={!vox} />, run: toggleVox },
  ];
  const matchedCommands = launcherOn
    ? commands
        .map((cmd) => ({ cmd, score: matchScore(query, cmd.label) }))
        .filter((x) => x.score >= 40)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map(({ cmd }): LauncherRow => ({ type: "command", ...cmd }))
    : [];
  const launcherRows: LauncherRow[] = launcherOn
    ? [
        { type: "ask", text: query },
        ...matchedCommands,
        ...results.map((result): LauncherRow => ({ type: "result", result })),
      ]
    : [];
  // Only "Ask" in the list: nothing local matched, so keep the normal view.
  const showLauncher = launcherRows.length > 1;

  const runRow = (row: LauncherRow, app?: "explorer" | "terminal") => {
    if (row.type === "ask") return send(row.text);
    setInput("");
    if (row.type === "command") return row.run();
    const r = row.result;
    sendCore({ type: "launch", kind: r.kind, id: r.id, ...(app ? { app } : {}) });
    hideWindow(); // like Spotlight: the app opens, the launcher gets out of the way
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (e.key === "Escape") {
        e.preventDefault();
        if (recorder.current.active) {
          recorder.current.cancel();
          setRecording(false);
        } else if (player.current.speaking) player.current.stop();
        else if (showSettings) setShowSettings(false);
        else if (showAgents) setShowAgents(false);
        else if (showHistory) setShowHistory(false);
        else if (showLog) setShowLog(false);
        else {
          setSelection(null);
          hideWindow();
        }
      } else if (e.ctrlKey && k === "n") {
        e.preventDefault();
        newChat();
      } else if (e.ctrlKey && k === "l") {
        e.preventDefault();
        toggleLog();
      } else if (e.ctrlKey && k === "j") {
        e.preventDefault();
        toggleAgents();
      } else if (e.ctrlKey && k === ",") {
        e.preventDefault();
        toggleSettings();
      } else if (e.ctrlKey && /^[1-6]$/.test(k)) {
        e.preventDefault();
        menu[Number(k) - 1]?.run();
      } else if (view === "home" && !input && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        setSelected((s) => (s + (e.key === "ArrowDown" ? 1 : menu.length - 1)) % menu.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Exchanges: the log shows them all; otherwise only the latest one.
  const visible = showLog ? messages : messages.slice(-2);
  const activeModel = info?.providers.find((p) => p.id === info.provider)?.model;
  const hint = activity ?? t.state[hudState];

  const renderMessage = (m: ChatMessage) =>
    m.role === "user" ? (
      <div key={m.id} className="q">
        {m.voice && <MicIcon />}
        <span>
          {m.text || <span className="muted">{t.transcribing}</span>}
          {m.quote && (
            <span className="quote" dir="auto">
              {m.quote}
            </span>
          )}
        </span>
      </div>
    ) : (
      <div key={m.id} className="a">
        {m.tools.length > 0 && (
          <div className="ops">
            {m.tools.map((t, i) => (
              <div key={i}>{t}</div>
            ))}
          </div>
        )}
        {m.images?.map((img, i) => (
          <figure key={i} className="shot" title={t.sentPicture}>
            <img src={`data:image/jpeg;base64,${img.jpeg}`} alt={img.caption} />
            <figcaption>{img.caption}</figcaption>
          </figure>
        ))}
        {m.confirms?.map((c) => (
          <div key={c.callId} className={`confirm ${c.state}`}>
            <div className="confirm-title">{c.title}</div>
            <pre>{c.detail}</pre>
            {c.state === "pending" ? (
              <div className="confirm-actions">
                <button className="approve" onClick={() => answerConfirm(m.id, c.callId, true)}>
                  {t.confirm}
                </button>
                <button className="refuse" onClick={() => answerConfirm(m.id, c.callId, false)}>
                  {t.refuse}
                </button>
              </div>
            ) : (
              <div className="confirm-state">{c.state === "approved" ? t.confirmed : t.refused}</div>
            )}
          </div>
        ))}
        {m.streaming && !m.text && m.tools.length === 0 && <div className="dots" aria-label={t.thinkingLabel} />}
        {m.text && m.hold && <div className="dots" aria-label={t.preparingVoice} />}
        {m.text && !m.hold && (
          <div className="md">
            <Answer text={m.text} />
            {m.streaming && <span className="caret" />}
          </div>
        )}
        {m.usage && !m.streaming && !m.hold && (
          <div className="usage-line" dir="ltr" title={m.model}>
            {usageLine(m.usage, t.tokensWord)}
          </div>
        )}
        {m.text && !m.streaming && !m.hold && m.pasteTo !== undefined && (
          <div className="answer-actions">
            <button className="pill" onClick={() => pasteBack(m)} title={t.pasteHint}>
              {t.paste}
            </button>
            <button className="pill" onClick={() => copyAnswer(m)}>
              {copiedId === m.id ? t.copied : t.copy}
            </button>
          </div>
        )}
        {m.error && <div className="error">{m.error}</div>}
      </div>
    );

  return (
    <I18n.Provider value={t}>
      <div className={`launcher ${hudState}`} ref={rootRef} dir={t.dir} lang={uiLang}>
        {/* The search bar: status light, input, mic. Drag it to move the window. */}
        <div className={`bar glass ${recording ? "rec" : ""}`} data-tauri-drag-region>
          <span className="light" title={hint} aria-label={hint} />
          {recording ? (
            <div className="rec-text">{t.state.listening}</div>
          ) : (
            <textarea
              ref={inputRef}
              value={input}
              rows={1}
              placeholder={view === "history" ? t.searchChats : selection ? t.askSelection : t.askPlaceholder(name)}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (view === "history" && sessions?.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  e.preventDefault();
                  const n = sessions.length;
                  setHistorySel((s) => (s + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                } else if (view === "history" && e.key === "Enter") {
                  e.preventDefault();
                  const item = sessions?.[Math.min(historySel, sessions.length - 1)];
                  if (item) openSession(item);
                } else if (showLauncher && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  e.preventDefault();
                  const n = launcherRows.length;
                  setLaunchSel((s) => (s + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                } else if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (showLauncher) runRow(launcherRows[Math.min(launchSel, launcherRows.length - 1)]);
                  else if (input.trim()) send(input);
                  else if (view === "home") menu[selected].run();
                }
              }}
            />
          )}
          {busy || speaking ? (
            <button className="bar-btn stop" onClick={stop} title={t.stop} aria-label={t.stopLabel}>
              <StopIcon />
            </button>
          ) : (
            <button
              className={`bar-btn ${recording ? "on" : ""}`}
              onClick={() => void (recording ? stopRecording() : startRecording())}
              disabled={status !== "online" || info?.tasks.listen === "off"}
              title={info?.tasks.listen === "off" ? t.micOff : t.micHint(info?.voiceHotkey ?? "")}
              aria-label={t.micLabel}
            >
              <MicIcon />
            </button>
          )}
        </div>

        <div className="panel glass">
          {notice && (
            <div className="notice" onClick={() => setNotice(null)}>
              {notice}
            </div>
          )}

          {view === "home" &&
            dueReminders.map((m) => (
              <div key={m.id} className="reminder">
                <span className="reminder-text">
                  <b>{t.reminder}:</b> {m.text}
                  <div className="memory-meta">{dueLabel(m.due!, uiLang)}</div>
                </span>
                <button className="pill" onClick={() => sendCore({ type: "forgetMemory", id: m.id })}>
                  {t.done}
                </button>
              </div>
            ))}

          {showLauncher && (
            <Launcher
              rows={launcherRows}
              selected={Math.min(launchSel, launcherRows.length - 1)}
              name={name}
              onHover={setLaunchSel}
              onRun={runRow}
            />
          )}

          {selection && (
            <div className="selection-card">
              <div className="selection-head">
                <span>{t.selectedIn(selection.app)}</span>
                <button onClick={() => setSelection(null)} title={t.dropSelection} aria-label={t.dropSelection}>
                  ✕
                </button>
              </div>
              <div className="selection-text" dir="auto">
                {selection.text.length > 600 ? `${selection.text.slice(0, 600)}…` : selection.text}
              </div>
            </div>
          )}

          {(view === "home" || selection) && !showLauncher && (
            <div className="menu">
              {menu.map((item, i) => (
                <button
                  key={item.label}
                  className={`row ${i === selected ? "sel" : ""}`}
                  onMouseEnter={() => setSelected(i)}
                  onClick={item.run}
                  disabled={i < 4 && status !== "online"}
                >
                  <span className="row-icon">{item.icon}</span>
                  <span className="row-label">{item.label}</span>
                  <span className="keys" dir="ltr">
                    Ctrl {item.keys}
                  </span>
                </button>
              ))}
            </div>
          )}

          {view === "agents" && <Agents jobs={agentJobs} found={agentsFound} diffs={agentDiffs} send={sendCore} />}

          {view === "history" && (
            <History
              items={sessions}
              selected={Math.min(historySel, (sessions?.length ?? 1) - 1)}
              currentId={sessionId?.slice(sessionId.indexOf(":") + 1) ?? null}
              query={input.trim()}
              lang={uiLang}
              onHover={setHistorySel}
              onOpen={openSession}
              onDelete={removeSession}
            />
          )}

          {(view === "chat" || view === "log") && (
            <div className={`feed ${view}`} ref={feedRef}>
              {visible.length ? visible.map(renderMessage) : <div className="muted empty">{t.empty}</div>}
            </div>
          )}

          {view === "settings" && info && (
            <div className="settings">
              <div className="section">{t.appLanguage}</div>
              <div className="pills">
                {UI_LANGS.map((l) => (
                  <button
                    key={l.id}
                    className={`pill ${l.id === uiLang ? "active" : ""}`}
                    onClick={() => changeUiLang(l.id)}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
              <AiSettings
                providers={info.providers}
                active={info.provider}
                fallback={info.fallbackProvider}
                health={health}
                busy={!!busy}
                setupNeeded={setupNeeded}
                ask={ask}
                send={sendCore}
              />
              {!setupNeeded && <TaskSettings providers={info.providers} tasks={info.tasks} ask={ask} send={sendCore} />}
              {!setupNeeded && <AssistantSettings persona={info.persona} send={sendCore} />}
              {!setupNeeded && (
                <>
                  <div className="section">{t.work}</div>
                  <div className="assistant">
                    <div className="sub">{t.agentSessions}</div>
                    <div className="pills">
                      {[false, true].map((on) => (
                        <button
                          key={String(on)}
                          className={`pill ${info.work.agentSessions === on ? "active" : ""}`}
                          onClick={() => sendCore({ type: "setWork", work: { agentSessions: on } })}
                        >
                          {on ? t.on : t.off}
                        </button>
                      ))}
                    </div>
                    <div className="hint">{t.agentSessionsHint}</div>
                    <AgentPaths found={agentsFound} send={sendCore} />
                  </div>
                  <McpSettings servers={mcp} ask={ask} send={sendCore} />
                  <MemorySettings items={memory} lang={uiLang} send={sendCore} />
                  <PermissionSettings permissions={info.permissions} audit={audit} lang={uiLang} send={sendCore} />
                  <UsageSettings report={usage} send={sendCore} />
                </>
              )}
              {!setupNeeded && (
                <>
                  <div className="section">{t.wakeWord}</div>
                  <div className="assistant">
                    <div className="pills">
                      {[false, true].map((on) => (
                        <button
                          key={String(on)}
                          className={`pill ${info.wake.enabled === on ? "active" : ""}`}
                          onClick={() => sendCore({ type: "setWake", enabled: on })}
                          disabled={on && info.tasks.listen === "off"}
                        >
                          {on ? t.on : t.off}
                        </button>
                      ))}
                    </div>
                    <div className="hint">
                      {info.tasks.listen === "off"
                        ? t.wakeNeedsListen
                        : info.wake.state === "error"
                          ? `${t.wakeError}: ${info.wake.message ?? ""}`
                          : info.wake.state === "listening"
                            ? t.wakeListening(info.wake.phrase)
                            : t.wakeHint(info.wake.phrase || `Hey ${name}`)}
                    </div>
                  </div>
                </>
              )}
              {info.voice && info.tasks.speak !== "off" && (
                <>
                  <div className="section">{t.voice}</div>
                  <div className="pills">
                    {info.voice.options.map((v) => (
                      <button
                        key={v}
                        className={`pill ${v === info.voice?.current ? "active" : ""}`}
                        onClick={() => setVoice({ voice: v })}
                      >
                        {v}
                      </button>
                    ))}
                    <button className="pill" onClick={testVoice}>
                      ▶ {t.test}
                    </button>
                  </div>
                  {(
                    [
                      [t.pitch, "pitch", info.voice.pitch],
                      [t.speed, "speed", info.voice.speed],
                    ] as const
                  ).map(([label, key, value]) => (
                    <div key={key} className="knob">
                      <span>{label}</span>
                      <button className="pill" onClick={() => setVoice({ [key]: +(value - 0.05).toFixed(2) })}>
                        −
                      </button>
                      <span className="knob-value">{value.toFixed(2)}</span>
                      <button className="pill" onClick={() => setVoice({ [key]: +(value + 0.05).toFixed(2) })}>
                        +
                      </button>
                    </div>
                  ))}
                </>
              )}
              <div className="help">
                {t.helpHold} <b>{info.voiceHotkey ?? "—"}</b> · {t.helpKeys}
              </div>
            </div>
          )}

          <div className="foot">
            <span className="foot-state">
              {view === "home" && hudState === "standby" ? (activeModel ?? "…") : hint}
            </span>
            <button className={`foot-btn ${vox ? "" : "off"}`} onClick={toggleVox} title={vox ? t.voiceOn : t.muted}>
              <SpeakerIcon on={vox} />
            </button>
            {view !== "home" && (
              <>
                <button className={`foot-btn ${showAgents ? "on" : ""}`} onClick={toggleAgents} title={t.agentsTip}>
                  <AgentIcon />
                </button>
                <button className={`foot-btn ${showHistory ? "on" : ""}`} onClick={toggleLog} title={t.historyTip}>
                  <HistoryIcon />
                </button>
                <button
                  className={`foot-btn ${showSettings ? "on" : ""}`}
                  onClick={toggleSettings}
                  title={t.settingsTip}
                >
                  <GearIcon />
                </button>
                <button className="foot-btn" onClick={newChat} disabled={!!busy} title={t.newTip}>
                  {t.newChat}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </I18n.Provider>
  );
}
