// Messages between the UI (Tauri webview) and the core (Node),
// sent as JSON over a localhost WebSocket.

export type ClientMessage =
  /** `speak`: also read the answer aloud (the HUD's VOX switch). `selection`: text selected in another app. */
  | { type: "chat"; id: string; text: string; sessionId: string | null; speak?: boolean; selection?: SelectedText }
  /** A voice message: 16 kHz mono WAV, base64. The core transcribes it, then answers. */
  | { type: "voice"; id: string; audio: string; sessionId: string | null; speak?: boolean }
  | { type: "stop"; id: string }
  | { type: "setProvider"; provider: string }
  /** Change the assistant's voice: which TTS voice, speed, and pitch (saved in the config). */
  | { type: "setVoice"; voice?: string; speed?: number; pitch?: number }
  /** Say this text with the current voice (the HUD's voice test). */
  | { type: "say"; id: string; text: string }
  /** The user's answer to a "confirm" request. */
  | { type: "confirm"; callId: string; approved: boolean }
  /**
   * Settings: try an AI server before saving it. Lists its models and, when `model` is given,
   * sends one tiny chat to check the key and model work. `id` = reuse that saved provider's key.
   */
  | { type: "checkProvider"; reqId: string; id?: string; baseUrl: string; apiKey?: string; model?: string }
  /** Settings: add or update one of the user's AI providers and make it the active one. No apiKey = keep the saved key. */
  | {
      type: "saveProvider";
      reqId: string;
      id: string;
      label: string;
      baseUrl: string;
      apiKey?: string;
      model: string;
      /** Tried in order when the main model fails (up to 3). */
      fallbackModels?: string[];
    }
  /** Agents view. Answered with "agents"; the full diff of a job with "agentDiff". */
  | { type: "getAgents" }
  | { type: "stopAgent"; id: string }
  | { type: "getAgentDiff"; id: string }
  | { type: "clearAgents" }
  /** Settings → Work: where Claude Code / Codex is, when it is not found by itself (null = find it). */
  | { type: "setAgentPath"; agent: AgentKind; path: string | null }
  /** Settings → MCP. Answered with "mcp" (and "mcpSaved" for save/import). */
  | { type: "getMcp" }
  | { type: "saveMcp"; reqId: string; id?: string; name: string; command?: string; url?: string; secret?: string }
  | { type: "importMcp"; reqId: string; json: string }
  | { type: "removeMcp"; id: string }
  | { type: "setMcpEnabled"; id: string; enabled: boolean }
  | { type: "restartMcp"; id: string }
  /** The app language: the core's own messages (errors, status lines) follow it. */
  | { type: "setUiLang"; lang: UiLang }
  /** Can each AI be reached right now? Answered with "health". */
  | { type: "checkHealth" }
  /** The AI to switch to when the active one fails before answering; null = none. */
  | { type: "setFallbackProvider"; id: string | null }
  | { type: "removeProvider"; id: string }
  /** Settings → Tasks: which provider and model does a job. Listen can be "off"; speak can be "windows" or "off". */
  | { type: "setTask"; task: "chat" | "listen" | "speak" | "see"; choice: TaskChoice | "off" | "windows" | "chat" }
  /** Settings → Assistant: name, personality, language... Only the fields given change. */
  | { type: "setPersona"; persona: Partial<Persona> }
  /** Settings → Work: what the assistant may read to know the user's work. */
  | { type: "setWork"; work: Partial<WorkSettings> }
  | { type: "setWake"; enabled: boolean }
  /** Settings → Memory: get the list (answered with "memory"), delete one item, or all of them. */
  | { type: "getMemory" }
  | { type: "forgetMemory"; id: string }
  | { type: "forgetAllMemory" }
  /** Settings → Permissions: allow, ask or deny a group of tools. */
  | { type: "setPermission"; group: ToolGroup; level: PermissionLevel }
  /** Settings → Permissions: the activity log (answered with "audit"), or clear it. */
  | { type: "getAudit" }
  | { type: "clearAudit" }
  /** Launcher: local results for what the user is typing (answered with "searchResults"). */
  | { type: "search"; reqId: number; query: string }
  /** Chat history: list past chats (answered with "sessions"), open one ("session"), delete one. */
  | { type: "listSessions"; reqId: number; query?: string }
  /** Settings → Usage: totals (answered with "usage"), a model's price, or forget the counts. */
  | { type: "getUsage" }
  | { type: "setPrice"; key: string; price: ModelPrice | null }
  | { type: "clearUsage" }
  | { type: "openSession"; id: string }
  | { type: "deleteSession"; id: string }
  /** Launcher: open a result. Projects open in VS Code unless `app` says otherwise. */
  | { type: "launch"; kind: "project" | "app"; id: string; app?: "vscode" | "explorer" | "terminal" }
  /** Selection hotkey: copy what is selected in this window (the one in front when it was pressed). */
  | { type: "grabSelection"; reqId: number; hwnd: number }
  /** Put this text in place of the selection in that window (the user's Paste button). */
  | { type: "pasteText"; hwnd: number; text: string };

/** An MCP server added in Settings → MCP, with its live state. Secrets never come back: only names. */
export interface McpServerInfo {
  id: string;
  name: string;
  enabled: boolean;
  /** Command line, for a server started on this PC. */
  command?: string;
  /** Address, for a remote server. */
  url?: string;
  /** Names of the environment variables saved for it (values stay in the core). */
  envNames: string[];
  /** An env block or a bearer token is saved. */
  hasSecret: boolean;
  state: "off" | "connecting" | "ready" | "error";
  message?: string;
  tools: string[];
}

/** Coding agents Hudly can hand a task to (2.2). */
export const AGENT_KINDS = ["claude", "codex"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export interface AgentStep {
  at: string;
  text: string;
}

/** A file the job changed, from git: lines added and removed (-1 for a binary file). */
export interface AgentFile {
  path: string;
  added: number;
  removed: number;
}

/** A coding task running (or run) by Claude Code or Codex in one of the user's projects. */
export interface AgentJobInfo {
  id: string;
  agent: AgentKind;
  project: string;
  path: string;
  task: string;
  state: "running" | "done" | "failed" | "stopped";
  startedAt: string;
  endedAt?: string;
  /** Last steps (tool uses, short notes), newest last. */
  steps: AgentStep[];
  /** The agent's final answer. */
  summary?: string;
  error?: string;
  files: AgentFile[];
  cost?: number;
}

/** Languages of the app itself (menus, errors, status lines). The answer language is separate. */
export const UI_LANG_IDS = ["en", "fr", "ar"] as const;
export type UiLang = (typeof UI_LANG_IDS)[number];

/** Tokens of one reply (all tool rounds); cost in USD when it is known. */
export interface ReplyUsage {
  input: number;
  output: number;
  cost?: number;
}

/** USD per 1M tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}

export interface UsageTotals {
  input: number;
  output: number;
  replies: number;
  /** Only the replies whose cost was known. */
  cost?: number;
}

/** Totals keyed by "provider/model". */
export interface UsageReport {
  today: Record<string, UsageTotals>;
  week: Record<string, UsageTotals>;
  month: Record<string, UsageTotals>;
  prices: Record<string, ModelPrice>;
}

/** A past chat in the history list. `id` is the file id, without the provider prefix. */
export interface SessionSummary {
  id: string;
  /** The first question, cut to one line. */
  title: string;
  /** The last answer, cut to one line. */
  preview: string;
  count: number;
  updatedAt: string;
}

export interface SessionMessage {
  role: "user" | "assistant";
  text: string;
}

/** A local launcher result. */
export interface SearchResult {
  kind: "project" | "app";
  /** project: "<project id>#<checkout index>"; app: the Start menu app id. */
  id: string;
  title: string;
  subtitle: string;
}

/**
 * Tools come in groups the user can allow, make ask every time, or turn off.
 * allow: run as usual (risky actions inside a group still ask). ask: confirm every call. deny: the model never sees them.
 */
export type PermissionLevel = "allow" | "ask" | "deny";

export const TOOL_GROUPS = [
  "files",
  "apps",
  "clipboard",
  "powershell",
  "browser",
  "desktop",
  "projects",
  "work",
  "memory",
  "agents",
  "screen",
  "mcp",
] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];
export type Permissions = Record<ToolGroup, PermissionLevel>;

/** Levels a group can take. PowerShell can never run without asking. */
export function levelsFor(group: ToolGroup): PermissionLevel[] {
  return group === "powershell" ? ["ask", "deny"] : ["allow", "ask", "deny"];
}

/** One action the assistant took (or tried), newest last in audit.jsonl. */
export interface AuditEntry {
  /** ISO time. */
  at: string;
  tool: string;
  group: ToolGroup | null;
  /** Short, cut summary of the arguments. */
  detail: string;
  /** done: ran. refused: the user said no. denied: turned off in Settings. error: it failed. */
  outcome: "done" | "refused" | "denied" | "error";
}

/** What a memory is about. A reminder has a due date. */
export type MemoryKind = "about" | "preference" | "project" | "decision" | "reminder";

/** One thing the assistant remembers between chats (memory.json, this PC only). */
export interface MemoryItem {
  id: string;
  text: string;
  kind: MemoryKind;
  /** Project id when it is about one project. */
  project?: string;
  /** ISO time: a reminder is shown from then on, until the user says it is done. */
  due?: string;
  created: string;
  updated?: string;
}

/** Settings → Work. Git activity is always on; the coding-agent history is opt-in. */
/** Wake word ("Hey Hudly"): Windows speech recognition on this PC, off until the user turns it on. */
export interface WakeInfo {
  enabled: boolean;
  state: "off" | "starting" | "listening" | "error";
  /** What to say, e.g. "Hey Hudly". */
  phrase: string;
  message?: string;
}

export interface WorkSettings {
  /** Read Claude Code and Codex sessions on this PC (they can hold client code and secrets). */
  agentSessions: boolean;
}

/** Which language the assistant answers in. "auto" = the language the user wrote in. */
export type Language = "auto" | "en" | "fr" | "ar" | "darija";

/** What to do with text selected in another app (the selection hotkey). */
export const SELECTION_ACTIONS = ["explain", "fix", "translate", "reply"] as const;
export type SelectionAction = (typeof SELECTION_ACTIONS)[number];
export interface SelectedText {
  text: string;
  /** The app it came from (process name). */
  app: string;
  /** None: the user typed their own question about it. */
  action?: SelectionAction;
}
export const LANGUAGES: { id: Language; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
  { id: "ar", label: "العربية" },
  { id: "darija", label: "Darija" },
];

/** Ready-made characters; the prompt text for each lives in the core. */
export type Personality = "crew" | "jarvis" | "funny" | "direct";
export const PERSONALITIES: { id: Personality; label: string; hint: string }[] = [
  { id: "crew", label: "Energetic", hint: "Cheerful, loyal, fast" },
  { id: "jarvis", label: "Butler", hint: "Calm, polite, professional" },
  { id: "funny", label: "Funny", hint: "Playful, light jokes" },
  { id: "direct", label: "Direct", hint: "Answer first, no small talk" },
];

/** Who the assistant is and who it talks to (Settings → Assistant). */
export interface Persona {
  assistantName: string;
  userName: string;
  /** One line about the user, e.g. "a developer who works on Laravel and Flutter apps". */
  userAbout: string;
  personality: Personality;
  /** Extra instructions in the user's own words, e.g. "call me boss". */
  personalityNote: string;
  language: Language;
}

/** One job done by one model of one provider. */
export interface TaskChoice {
  provider: string;
  model: string;
}

export interface Tasks {
  chat: TaskChoice;
  listen: TaskChoice | "off";
  speak: TaskChoice | "windows" | "off";
  /** Screen vision: a model that reads images, "chat" (the chat model) or off. */
  see: TaskChoice | "chat" | "off";
}

export interface ProviderInfo {
  id: string;
  /** Display name, e.g. "OpenAI". */
  label: string;
  type: string;
  model: string;
  /** False when the key it needs is missing. */
  ready: boolean;
  /** A key is stored for it (never the key itself). Local servers have none. */
  hasKey: boolean;
  /** Added by the user in Settings: can be edited and removed. */
  custom: boolean;
  baseUrl?: string;
  /** Backup models of this AI, tried in order when the main one fails. */
  fallbackModels: string[];
}

/** ok: answered; key: key refused; down: no answer; nokey: key missing; unknown: not checked (not OpenAI-compatible). */
export interface ProviderHealth {
  state: "ok" | "key" | "down" | "nokey" | "unknown";
  /** Round trip in ms when it answered. */
  ms?: number;
  message?: string;
}

export type ServerMessage =
  | {
      type: "ready";
      assistantName: string;
      profile: string;
      provider: string;
      /** Backup AI when the active one fails before answering. */
      fallbackProvider: string | null;
      providers: ProviderInfo[];
      voiceHotkey: string | null;
      /** Copies the selected text in any app and opens the assistant on it. */
      selectionHotkey: string | null;
      tasks: Tasks;
      persona: Persona;
      work: WorkSettings;
      wake: WakeInfo;
      permissions: Permissions;
      voice: { current: string; options: string[]; speed: number; pitch: number } | null;
    }
  | { type: "start"; id: string }
  /** What the user said in a voice message. */
  | { type: "transcript"; id: string; text: string }
  | { type: "delta"; id: string; text: string }
  | { type: "tool"; id: string; name: string }
  /** The assistant wants to do something that needs the user's OK (e.g. run a PowerShell command). */
  | { type: "confirm"; id: string; callId: string; title: string; detail: string }
  | { type: "done"; id: string; sessionId: string; model: string; usage?: ReplyUsage }
  | { type: "usage"; report: UsageReport }
  | { type: "health"; results: Record<string, ProviderHealth> }
  | { type: "mcp"; servers: McpServerInfo[] }
  | { type: "agents"; jobs: AgentJobInfo[]; found: Record<AgentKind, string | null> }
  | { type: "agentDiff"; id: string; diff: string }
  /** A picture the assistant looked at during this answer (JPEG, base64), shown small under it. */
  | { type: "image"; id: string; jpeg: string; caption: string }
  /** Answer to grabSelection; `text` is empty when nothing was selected. */
  | { type: "selection"; reqId: number; text: string; app: string; error?: string }
  | { type: "pasted"; ok: boolean; message?: string }
  /** The wake word was heard: listen for the question (and stop talking, if it was). */
  | { type: "wake" }
  | { type: "wakeState"; wake: WakeInfo }
  | { type: "mcpSaved"; reqId: string; ok: boolean; message: string; id?: string }
  /** Part of the spoken answer: MP3 or WAV (base64), played in `seq` order. `audio: null` = nothing to play (end marker or skipped). */
  | { type: "speech"; id: string; seq: number; audio: string | null; last: boolean }
  | { type: "error"; id: string | null; message: string }
  /** Answer to checkProvider: the models the server lists, and whether the test chat worked. */
  | { type: "providerCheck"; reqId: string; ok: boolean; message: string; models: string[] }
  /** Answer to saveProvider. A "ready" with the new list follows when it worked. */
  | { type: "providerSaved"; reqId: string; ok: boolean; message: string }
  /** Everything the assistant remembers; sent on getMemory and after every change. */
  | { type: "memory"; items: MemoryItem[] }
  /** The activity log, newest first; sent on getAudit and clearAudit. */
  | { type: "audit"; entries: AuditEntry[] }
  /** Answer to search; reqId lets the UI drop answers to older keystrokes. */
  | { type: "searchResults"; reqId: number; results: SearchResult[] }
  | { type: "sessions"; reqId: number; items: SessionSummary[] }
  /** A past chat to show and continue; messages is null when it no longer exists. */
  | { type: "session"; id: string; messages: SessionMessage[] | null };
