import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentKind,
  Language,
  PermissionLevel,
  Permissions,
  Persona,
  Personality,
  ToolGroup,
  UiLang,
  WorkSettings,
} from "../../shared/protocol.ts";
import { getKey } from "./keys.ts";
import { DATA_DIR, ROOT } from "./paths.ts";
import { levelsFor, resolvePermissions } from "./permissions.ts";
import { m, setMessageLang } from "./messages.ts";

export { DATA_DIR, ROOT };

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** Any server that speaks OpenAI's /chat/completions: OpenAI, Gemini, Claude, OpenRouter, Groq, Ollama, a self-hosted gateway... */
export interface OpenAICompatibleProvider {
  type: "openai-compatible";
  baseUrl: string;
  /** Name of the env var (in core/.env) that holds the key. Omit for local servers. */
  apiKeyEnv?: string;
  /** Key typed in Settings, stored encrypted under this id (see keys.ts). */
  keyId?: string;
  /** Shown in Settings (e.g. "OpenAI"); the id is used when missing. */
  label?: string;
  model: string;
  /** Tried in order when the main model keeps failing. */
  fallbackModels?: string[];
  /** Attempts per model before moving to the next one (default 1). */
  attempts?: number;
  /** Max wait for a model to start answering before trying the next (default 25). */
  timeoutSeconds?: number;
  /** Give the model the PC tools (default true). Set false for models without function calling. */
  tools?: boolean;
}

/** Claude through the Claude Agent SDK (tools: web search, read files...). */
export interface ClaudeAgentProvider {
  type: "claude-agent";
  apiKeyEnv?: string;
  label?: string;
  model: string;
  effort?: Effort;
  tools?: string[];
}

export type ProviderConfig = OpenAICompatibleProvider | ClaudeAgentProvider;

export interface VoiceConfig {
  /** Hold to talk, release to send. */
  hotkey: string;
  /** Default provider for listening and speaking (an openai-compatible one with /audio/*). Users pick their own in Settings → Tasks. */
  provider?: string;
  /** Speech-to-text model (default "auto"). */
  sttModel?: string;
  /** Text-to-speech model and voice (defaults "auto", "nova"). */
  ttsModel?: string;
  ttsVoice?: string;
  /** Voices to offer in Settings (the freellm gateway really has 3 distinct ones). */
  voices?: string[];
  /** Speaking speed sent to the TTS (0.75–1.5, default 1). */
  ttsSpeed?: number;
  /** Played faster/higher by the UI for a younger, livelier sound (0.85–1.3, default 1). */
  pitch?: number;
}

/** One job done by one model of one provider (e.g. listening with OpenAI whisper-1). */
export interface TaskChoice {
  provider: string;
  model: string;
}
/** Voice input: a provider model, or off (type only). */
export type ListenChoice = TaskChoice | "off";
/** Voice output: a provider model, the free built-in Windows voice, or off. */
export type SpeakChoice = TaskChoice | "windows" | "off";
export type SeeChoice = TaskChoice | "chat" | "off";

export interface AppConfig {
  assistantName: string;
  /** Empty in the product build: the prompt then says "the user". */
  userName: string;
  /** One line about the user for the prompt (optional). */
  userAbout?: string;
  personality?: Personality;
  /** Extra personality instructions in the user's words. */
  personalityNote?: string;
  /** Answer language; "auto" (default) follows the user. */
  language?: Language;
  provider: string;
  /** Used when every model of the active provider fails before answering. */
  fallbackProvider?: string;
  providers: Record<string, ProviderConfig>;
  voice?: VoiceConfig;
  /** Which model does each voice job (resolved from the user's choices and the voice defaults). */
  tasks: { listen: ListenChoice; speak: SpeakChoice; see: SeeChoice };
  /** Settings → Work. */
  work: WorkSettings;
  /** Settings → Permissions. */
  permissions: Permissions;
  hotkey: string;
  /** Copies the selected text in any app and opens the assistant on it (read by the Rust side). */
  selectionHotkey?: string;
  hideOnBlur: boolean;
  corePort: number;
}

/** Shipped defaults (in the repo / next to the installed app). Never written by the app. */
const CONFIG_FILE = join(ROOT, "hudly.config.json");
/** What the user changed in the app: their own AI providers, the active one, voice settings. */
const SETTINGS_FILE = join(DATA_DIR, "settings.json");

interface UserSettings {
  /** App language, set by the UI: the language of the core's own messages. */
  uiLang?: string;
  provider?: string;
  fallbackProvider?: string;
  /** Providers the user added in Settings (their keys are in keys.ts, under keyId). */
  providers?: Record<string, ProviderConfig>;
  voice?: Partial<VoiceConfig>;
  /** Settings → Tasks. chat overrides provider + that provider's model. */
  tasks?: { chat?: TaskChoice; listen?: ListenChoice; speak?: SpeakChoice; see?: SeeChoice };
  /** Settings → Assistant. */
  persona?: Partial<Persona>;
  /** Settings → Work. */
  work?: Partial<WorkSettings>;
  /** Settings → Voice: listen for "Hey <name>" (off by default: the mic stays open). */
  wake?: { enabled?: boolean };
  /** Settings → Permissions: only the groups the user changed. */
  permissions?: Partial<Record<ToolGroup, PermissionLevel>>;
  /** Settings → Work: paths to Claude Code / Codex set by hand (else they are looked for). */
  agentPaths?: Partial<Record<AgentKind, string>>;
  /** Settings → MCP: servers whose tools the assistant can use. */
  mcp?: Record<string, McpServerConfig>;
}

/**
 * An MCP server: a command started on this PC (stdio) or a URL (Streamable HTTP).
 * Secrets never sit here: a command's environment values, or a URL's bearer token, are in the
 * key store under keyId. Only the variable names are kept in clear, to show them in Settings.
 */
export interface McpServerConfig {
  name: string;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  envNames?: string[];
  keyId?: string;
}

export function loadAgentPaths(): Partial<Record<AgentKind, string>> {
  return loadUserSettings().agentPaths ?? {};
}

export function saveAgentPath(agent: AgentKind, path: string | null): void {
  const user = loadUserSettings();
  const paths = { ...user.agentPaths };
  if (path?.trim()) paths[agent] = path.trim();
  else delete paths[agent];
  saveUserSettings({ ...user, agentPaths: paths });
}

export function loadMcpServers(): Record<string, McpServerConfig> {
  return loadUserSettings().mcp ?? {};
}

export function saveMcpServers(servers: Record<string, McpServerConfig>): void {
  saveUserSettings({ ...loadUserSettings(), mcp: servers });
}

function loadUserSettings(): UserSettings {
  return existsSync(SETTINGS_FILE) ? (JSON.parse(readFileSync(SETTINGS_FILE, "utf8")) as UserSettings) : {};
}

function saveUserSettings(s: UserSettings): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2) + "\n");
}

/** Ids of the providers the user added (they can edit and remove those; the shipped ones stay). */
export function userProviderIds(): string[] {
  return Object.keys(loadUserSettings().providers ?? {});
}

/** Defaults + the user's settings on top. Read on every message, so changes apply without a restart. */
export function loadConfig(): AppConfig {
  const defaults = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Omit<AppConfig, "tasks" | "work" | "permissions">;
  const user = loadUserSettings();
  const voice = defaults.voice ? { ...defaults.voice, ...user.voice } : undefined;
  const config: AppConfig = {
    ...defaults,
    ...user.persona,
    providers: { ...defaults.providers, ...user.providers },
    provider: user.provider ?? defaults.provider,
    fallbackProvider: user.fallbackProvider ?? defaults.fallbackProvider,
    voice,
    // Off until the user allows it: those sessions can hold client code and secrets.
    work: { agentSessions: false, ...user.work },
    permissions: resolvePermissions(user.permissions),
    tasks: {
      listen:
        user.tasks?.listen ?? (voice?.provider ? { provider: voice.provider, model: voice.sttModel ?? "auto" } : "off"),
      speak:
        user.tasks?.speak ??
        (voice?.provider ? { provider: voice.provider, model: voice.ttsModel ?? "auto" } : "windows"),
      // Most chat models today read images too.
      see: user.tasks?.see ?? "chat",
    },
  };
  // Chat task: a provider and a model the user picked (maybe not that provider's default model).
  const chat = user.tasks?.chat;
  const chatProvider = chat ? config.providers[chat.provider] : undefined;
  if (chat && chatProvider) {
    config.provider = chat.provider;
    if (chat.model && chat.model !== chatProvider.model) {
      // The backups stay backups; the model picked in Tasks is never its own backup.
      config.providers[chat.provider] =
        chatProvider.type === "openai-compatible"
          ? {
              ...chatProvider,
              model: chat.model,
              fallbackModels: (chatProvider.fallbackModels ?? []).filter((m) => m !== chat.model),
            }
          : { ...chatProvider, model: chat.model };
    }
  }
  // A voice task whose provider was removed: use the safe choice instead.
  const gone = (c: ListenChoice | SpeakChoice | SeeChoice) =>
    typeof c === "object" && config.providers[c.provider]?.type !== "openai-compatible";
  if (gone(config.tasks.listen)) config.tasks.listen = "off";
  if (gone(config.tasks.speak)) config.tasks.speak = "windows";
  if (gone(config.tasks.see)) config.tasks.see = "chat";
  // A provider that was removed: fall back to one that exists rather than failing every message.
  if (!config.providers[config.provider]) config.provider = Object.keys(config.providers)[0] ?? config.provider;
  if (config.fallbackProvider && !config.providers[config.fallbackProvider]) config.fallbackProvider = undefined;
  return config;
}

/** Settings → AI: the AI to switch to when the active one fails before answering. */
export function setFallbackProvider(id: string | null): AppConfig {
  if (id !== null && loadConfig().providers[id]?.type !== "openai-compatible")
    throw new Error(m().backupMustBeCompatible);
  saveUserSettings({ ...loadUserSettings(), fallbackProvider: id ?? undefined });
  return loadConfig();
}

/** The app language changed in the UI: the core's messages follow it, now and after a restart. */
export function setUiLang(lang: UiLang): void {
  setMessageLang(lang);
  const user = loadUserSettings();
  if (user.uiLang !== lang) saveUserSettings({ ...user, uiLang: lang });
}

/** At start, before the UI connects. */
export function loadUiLang(): void {
  setMessageLang(loadUserSettings().uiLang);
}

export function setActiveProvider(id: string): AppConfig {
  if (!loadConfig().providers[id]) throw new Error(`Unknown provider "${id}".`);
  const user = loadUserSettings();
  saveUserSettings({ ...user, provider: id, tasks: { ...user.tasks, chat: undefined } });
  return loadConfig();
}

export type TaskName = "chat" | "listen" | "speak" | "see";

/** Settings → Tasks: which provider and model does this job. */
export function setTask(task: TaskName, choice: TaskChoice | "off" | "windows" | "chat"): AppConfig {
  const config = loadConfig();
  const user = loadUserSettings();
  if (typeof choice === "object") {
    const p = config.providers[choice.provider];
    if (!p) throw new Error(`Unknown provider "${choice.provider}".`);
    if (task !== "chat" && p.type !== "openai-compatible")
      throw new Error(`${p.label ?? choice.provider} can't do voice.`);
    if (!choice.model.trim()) throw new Error(m().chooseModel);
    choice = { provider: choice.provider, model: choice.model.trim() };
  }
  if (task === "chat") {
    if (typeof choice !== "object") throw new Error("Chat needs a provider and a model.");
    saveUserSettings({ ...user, provider: choice.provider, tasks: { ...user.tasks, chat: choice } });
  } else if (task === "listen") {
    if (choice === "windows" || choice === "chat") throw new Error("Listen needs a provider, or off.");
    saveUserSettings({ ...user, tasks: { ...user.tasks, listen: choice } });
  } else if (task === "see") {
    if (choice === "windows") throw new Error("See needs a provider, the chat model, or off.");
    saveUserSettings({ ...user, tasks: { ...user.tasks, see: choice } });
  } else {
    if (choice === "chat") throw new Error("Speak needs a provider, Windows, or off.");
    saveUserSettings({ ...user, tasks: { ...user.tasks, speak: choice } });
  }
  return loadConfig();
}

/** Adds or replaces one of the user's providers and makes it the active one. */
export function saveUserProvider(id: string, p: ProviderConfig): void {
  const user = loadUserSettings();
  saveUserSettings({
    ...user,
    providers: { ...user.providers, [id]: p },
    provider: id,
    tasks: { ...user.tasks, chat: undefined },
  });
}

export function removeUserProvider(id: string): void {
  const user = loadUserSettings();
  const providers = { ...user.providers };
  delete providers[id];
  const uses = (c: ListenChoice | SpeakChoice | TaskChoice | undefined) => typeof c === "object" && c.provider === id;
  const tasks = { ...user.tasks };
  if (uses(tasks.chat)) delete tasks.chat;
  if (uses(tasks.listen)) delete tasks.listen;
  if (uses(tasks.speak)) delete tasks.speak;
  saveUserSettings({ ...user, providers, tasks, provider: user.provider === id ? undefined : user.provider });
}

export function setVoiceSettings(patch: Partial<Pick<VoiceConfig, "ttsVoice" | "ttsSpeed" | "pitch">>): AppConfig {
  if (!loadConfig().voice) throw new Error('No "voice" section in hudly.config.json.');
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 100) / 100;
  const user = loadUserSettings();
  const voice = { ...user.voice };
  if (patch.ttsVoice) voice.ttsVoice = patch.ttsVoice;
  if (patch.ttsSpeed !== undefined) voice.ttsSpeed = clamp(patch.ttsSpeed, 0.75, 1.5);
  if (patch.pitch !== undefined) voice.pitch = clamp(patch.pitch, 0.85, 1.3);
  saveUserSettings({ ...user, voice });
  return loadConfig();
}

const PERSONALITY_IDS: Personality[] = ["crew", "jarvis", "funny", "direct"];
const LANGUAGE_IDS: Language[] = ["auto", "en", "fr", "ar", "darija"];

/** The persona as the UI shows it (defaults filled in). */
export function personaOf(config: AppConfig): Persona {
  return {
    assistantName: config.assistantName,
    userName: config.userName,
    userAbout: config.userAbout ?? "",
    personality: config.personality ?? "crew",
    personalityNote: config.personalityNote ?? "",
    language: config.language ?? "auto",
  };
}

/** Settings → Voice: the wake word on or off. */
export function setWakeEnabled(enabled: boolean): void {
  const user = loadUserSettings();
  saveUserSettings({ ...user, wake: { ...user.wake, enabled } });
}

export function wakeEnabled(): boolean {
  return loadUserSettings().wake?.enabled === true;
}

/** Settings → Work. */
export function setWork(patch: Partial<WorkSettings>): AppConfig {
  const user = loadUserSettings();
  const work = { ...user.work };
  if (typeof patch.agentSessions === "boolean") work.agentSessions = patch.agentSessions;
  saveUserSettings({ ...user, work });
  return loadConfig();
}

/** Settings → Permissions. */
export function setPermission(group: ToolGroup, level: PermissionLevel): AppConfig {
  if (!levelsFor(group).includes(level)) throw new Error(`"${level}" is not allowed for ${group}.`);
  const user = loadUserSettings();
  saveUserSettings({ ...user, permissions: { ...user.permissions, [group]: level } });
  return loadConfig();
}

/** Settings → Assistant. Text is trimmed and kept short, since it all goes into every prompt. */
export function setPersona(patch: Partial<Persona>): AppConfig {
  const user = loadUserSettings();
  const next: Partial<Persona> = { ...user.persona };
  const text = (v: string, max: number) => v.replace(/\s+/g, " ").trim().slice(0, max);
  if (patch.assistantName !== undefined) {
    const name = text(patch.assistantName, 30);
    if (!name) throw new Error("The assistant needs a name.");
    next.assistantName = name;
  }
  if (patch.userName !== undefined) next.userName = text(patch.userName, 40);
  if (patch.userAbout !== undefined) next.userAbout = text(patch.userAbout, 200);
  if (patch.personalityNote !== undefined) next.personalityNote = patch.personalityNote.trim().slice(0, 600);
  if (patch.personality !== undefined) {
    if (!PERSONALITY_IDS.includes(patch.personality)) throw new Error("Unknown personality.");
    next.personality = patch.personality;
  }
  if (patch.language !== undefined) {
    if (!LANGUAGE_IDS.includes(patch.language)) throw new Error("Unknown language.");
    next.language = patch.language;
  }
  saveUserSettings({ ...user, persona: next });
  return loadConfig();
}

export function apiKeyFor(p: ProviderConfig): string | undefined {
  if (p.apiKeyEnv && process.env[p.apiKeyEnv]) return process.env[p.apiKeyEnv];
  return p.type === "openai-compatible" && p.keyId ? getKey(p.keyId) : undefined;
}

/** True when the provider has the key it needs (local servers need none). */
export function providerReady(p: ProviderConfig): boolean {
  const needsKey = Boolean(p.apiKeyEnv) || (p.type === "openai-compatible" && Boolean(p.keyId));
  return !needsKey || Boolean(apiKeyFor(p));
}

/**
 * Machine profile ("home" / "work"). Set per PC in profile.local.json
 * (gitignored) or with the HUDLY_PROFILE env var.
 */
export function loadProfile(): string {
  if (process.env.HUDLY_PROFILE) return process.env.HUDLY_PROFILE;
  const file = join(DATA_DIR, "profile.local.json");
  if (existsSync(file)) {
    const { profile } = JSON.parse(readFileSync(file, "utf8")) as { profile?: string };
    if (profile) return profile;
  }
  return "home";
}

/** Loads core/.env (API keys) if present. */
export function loadSecrets(): void {
  const envFile = join(ROOT, "core", ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}
