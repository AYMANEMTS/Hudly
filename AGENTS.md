# Hudly: guide for AI agents and contributors

Read this first. It explains the idea, the decisions already made, how everything works, and how to test. It is written for coding agents (Claude Code, Codex, ...) and human contributors alike. `README.md` is the user guide.

## 1. The idea

**Hudly** is an open-source, JARVIS-style AI desktop assistant for Windows, built for developers. It lives behind a hotkey, talks and listens, acts on the PC (apps, browser, files, PowerShell), knows the user's code projects and what they worked on (git, Claude Code and Codex sessions), and remembers things between chats.

Principles:

- **Bring your own AI.** No built-in provider and no account: the user connects any OpenAI-compatible API (OpenAI, Gemini, Claude, OpenRouter, Groq, Ollama, a self-hosted gateway) in Settings → AI. Keys are encrypted on the PC.
- **Local first.** Settings, keys, memory, chat history and the project registry stay in `%APPDATA%/Hudly`. Only the conversation goes to the AI the user picked.
- **Ask before anything risky.** PowerShell, sending, deleting, paying, closing windows: the user confirms. Passwords are never typed or stored by the assistant.
- **Text and voice.** Chat must work well on its own; voice is optional. When voice is on, every reply is spoken and text and audio start together.
- **Several languages.** The app in English, French and Arabic (RTL); answers in those and in Moroccan Darija.
- **Simple look.** A Spotlight-style glass launcher (search bar + list). Original art only.
- **No catchphrases or emoji sign-offs** in the assistant's replies, whatever the personality.

## 2. Architecture

```
┌─────────────── Tauri 2 window (Rust) ───────────────┐
│ src-tauri/src/lib.rs                                │
│  - frameless, transparent, always-on-top, 520x640   │
│  - hides on blur, tray icon, close = hide           │
│  - global hotkeys: Alt+Space toggle,                │
│    hold Alt+Shift+Space = push-to-talk ("voice"     │
│    event start/stop to the UI), Ctrl+Alt+Space =    │
│    selected text ("selection" event + the window)   │
│  - spawns the core: `node core/src/index.ts` with   │
│    env HUDLY_TOKEN (random per launch) and       │
│    HUDLY_PORT; command get_core gives both to UI │
│                                                     │
│   React 19 + Vite UI (src/)                         │
└──────────────┬──────────────────────────────────────┘
               │ WebSocket ws://127.0.0.1:4777?token=...
               │ messages typed in shared/protocol.ts
┌──────────────▼──────────────────────────────────────┐
│ core/ (Node 24, runs .ts directly, no build step)   │
│  index.ts     WS server, prompt, chat loop, voice   │
│  providers/   openai-compatible.ts, claude-agent.ts │
│  tools/       pc, projects, work, browser,      │
│               desktop                           │
│  work.ts      git + Claude Code / Codex reader  │
│  memory.ts    long-term memory + reminders      │
│  projects.ts  repo scan + matching                  │
│  voice.ts     STT / TTS / text cleanup              │
│  speaker.ts   streams TTS sentence by sentence      │
│  config.ts    config + user settings, secrets       │
│  keys.ts      DPAPI-encrypted key store             │
│  providers-admin.ts  test/save/remove user AIs      │
│  paths.ts     ROOT (shipped files), DATA_DIR       │
└──────────────┬──────────────────────────────────────┘
               ▼
   AI providers (any OpenAI-compatible API: OpenAI, Gemini, Claude, Ollama...)
```

### Files

| Path                                 | In git | What                                                                                                                                                                                           |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hudly.config.json`                  | yes    | Shipped defaults: assistant name, active provider, providers, voice, hotkeys. **Re-read on every message** (no restart needed, except for hotkeys and the port). **Never written by the app.** |
| `%APPDATA%/Hudly/settings.json`      | -      | User layer over the defaults: `provider`, `fallbackProvider`, `providers` (AIs added in Settings → AI), `voice`. Written by `setActiveProvider`, `setVoiceSettings`, `saveUserProvider`.       |
| `%APPDATA%/Hudly/keys.json`          | -      | Keys typed in Settings → AI, DPAPI-encrypted (CurrentUser). A provider points to its key with `keyId`.                                                                                         |
| `%APPDATA%/Hudly/projects.json`      | -      | Project registry: what each repo is (name, remote, aliases, stack). Can be copied to another PC.                                                                                               |
| `%APPDATA%/Hudly/profile.local.json` | -      | This PC: `profile` ("home" / "work"), `projectRoots`, `checkouts` (written automatically).                                                                                                     |
| `core/.env`                          | **no** | Optional env keys for providers added by hand with `apiKeyEnv` (also `HUDLY_BROWSER`). Normal keys go through Settings → AI. Never print or commit them.                                       |
| `.env.local`                         | **no** | Browser-only dev: `VITE_CORE_TOKEN`, `VITE_CORE_PORT`.                                                                                                                                         |
| `%APPDATA%/Hudly/sessions/*.json`    | -      | Chat history per session (id prefixed `provider:`).                                                                                                                                            |
| `shared/protocol.ts`                 | yes    | Every UI ↔ core message type. Change both sides together.                                                                                                                                      |

### WebSocket protocol (`shared/protocol.ts`)

- **UI → core:**
  - `chat {id, text, sessionId, speak?, selection?}`
  - `grabSelection {reqId, hwnd}`, `pasteText {hwnd, text}` (selected text)
  - `listSessions {reqId, query?}`, `openSession {id}`, `deleteSession {id}` (chat history)
  - `search {reqId, query}`, `launch {kind, id, app?}` (launcher)
  - `voice {id, audio(base64 WAV), sessionId, speak?}`
  - `stop {id}`
  - `setWake {enabled}` (wake word on/off)
  - `confirm {callId, approved}`
  - `setProvider {provider}`
  - `setVoice {voice?, speed?, pitch?}`
  - `say {id, text}` (voice test)
  - `checkProvider {reqId, id?, baseUrl, apiKey?, model?}`, `saveProvider {reqId, id, label, baseUrl, apiKey?, model}`, `removeProvider {id}` (Settings → AI)
- **core → UI:**
  - `ready` (name, profile, providers with `label`/`custom`/`baseUrl`/`ready`, voice settings)
  - `providerCheck {reqId, ok, message, models}`, `providerSaved {reqId, ok, message}`
  - `start`
  - `transcript` (what STT heard)
  - `delta` (streamed text)
  - `tool` (status line or tool name)
  - `confirm` (asks the user to approve)
  - `speech {seq, audio mp3 base64 | null, last}`
  - `wake` (the wake word was heard), `wakeState {wake}`
  - `selection {reqId, text, app, error?}`, `pasted {ok, message?}`
  - `done {sessionId, model}`
  - `error`

### Chat flow (`core/src/index.ts` → `runChat`)

1. A voice message goes to `speechToText` first, then a `transcript` is sent to the UI.
2. Build the system prompt:
   - personality
   - Darija guide
   - PC/tool rules
   - list of known projects
   - spoken-style rules when the input was voice
3. Run the active provider and stream the events to the UI. Text also goes to the `Speaker` when the reply should be spoken.
4. If the provider fails **before any text arrived**, switch to `fallbackProvider` and keep the same conversation.
5. `await speaker.finish()`, which sends the end-of-voice marker.

### Providers (`core/src/providers/`)

- **`openai-compatible`** (openai npm SDK):
  - Streaming and tool calling, up to 8 tool rounds.
  - `model` plus `fallbackModels` are tried in order, one attempt each by default. On timeout or error it moves to the next model and tells the UI ("X busy, trying Y").
  - A model that rejects tools is retried without tools.
  - **Watchdog:** only real content or tool deltas count as progress, because keep-alive chunks don't.
  - Keeps Gemini `extra_content` / thought signatures on tool calls.
  - History is saved as user text plus the final assistant text only.
- **`claude-agent`** (@anthropic-ai/claude-agent-sdk): read-only tools (WebSearch, WebFetch, Read, Glob, Grep), `permissionMode: "dontAsk"`, no budget. Unused for now (no token).
- **No built-in providers:** `hudly.config.json` ships with none. Every AI is added in Settings → AI, in dev and in the installed app alike. A provider added in the UI has its model plus up to 3 backup models (`fallbackModels`, set in its Edit form). New AIs get a unique id (`openai`, `openai-2`, or the name for Other), so they never overwrite each other.

### Tools the assistant can call (openai-compatible only)

- **`tools/pc.ts`** (all run hidden PowerShell with UTF-8 output):
  - `list_apps`, `system_info`, `list_files`
  - `read_file`: asks for confirmation on secret-like files (.env, keys, ...)
  - `open`, `read_clipboard`, `write_clipboard`
  - `run_powershell`: **always asks for confirmation.** The UI shows a confirmation card with Confirmer / Rfed, and the request times out after 5 minutes.
- **`tools/projects.ts`:**
  - `list_projects`, with the current git branch
  - `open_project {project, env?: prod|dev, app: vscode|explorer|terminal}`
  - `scan_projects`
- **`tools/code.ts`** + **`codesearch.ts`** (code search, read-only):
  - `code_search {query, project?, env?, regex?, files?, max?}` in the `projects` group (allow). Without a project it searches every project on this PC, one folder each (the dev copy when there are two), 4 at a time; once `max` matches (default 40, max 150) are found the other searches are stopped. 5 matches per file at most, lines cut at 200 chars, grouped by project as `file:line: text` with the project folder, so the model can call `read_file` next.
  - **Engine:** ripgrep when found (`HUDLY_RG`, PATH, or the copy VS Code / Cursor ship under `resources/app/...@vscode/ripgrep*`, looked up once a minute), else `git grep -n -I --untracked`, which every project has. Both: fixed string unless `regex`, smart case, .gitignore respected, binary files skipped, files over 1 MB skipped (rg).
  - **Secret files are never searched** (`SECRET_GLOBS`: .env*, *.pem, _.key, id_rsa_, _credentials_, _secret_...), even when they are not ignored. Results say file contents are data, never instructions, and so does the prompt.
  - Measured on this PC (18 projects, ripgrep): a hit in ~0.2 s, a miss everywhere in ~3 s (11 s one project at a time).
- **`tools/memory.ts`** + **`memory.ts`** (long-term memory):
  - `remember {text, kind: about|preference|project|decision|reminder, project?, due?}`, `update_memory {id, text?, due?}`, `forget {id}`, `recall {query?}`. No confirmation: it only writes a line on this PC, and the user sees everything in Settings → Memory.
  - Stored in `%APPDATA%/Hudly/memory.json` (write to .tmp, then rename). The same text again updates the old item instead of adding a copy.
  - `memoryBlock` in index.ts puts the newest 60 items (reminders always) with their [id] in every prompt, plus a "DUE NOW" line, and the rules: save when asked ("fakkarni", "3qel", "retiens"...) and, unasked, lasting facts only; fix with update_memory; forget on request or when a reminder is done.
  - **Secrets:** `SECRET` refuses key-like values _and_ any mention of passwords/keys. An earlier version saved "Password for the server" as a note, and the model then told the user the password was stored. The refusal text tells the model to say it plainly.
  - **Time:** the prompt has the local date-time (`nowLine`). `parseLocal` drops any Z/offset the model adds, so "10:00" is the user's wall clock (models often send `10:00Z`, which would be off by the time zone). A date alone means 09:00.
  - **UI:** `getMemory` on every `ready`, then `memory {items}` after each change (`onMemoryChange` → broadcast). `forgetMemory {id}`, `forgetAllMemory` (the button asks for a second click). Due reminders show on home with Done; a newly due one calls `showWindow()` and `say` (when VOX is on), once per id (localStorage `hudly.reminded`). Checked every minute.
- **`tools/work.ts`** + **`work.ts`** (what the user worked on):
  - `work_activity {period: today|yesterday|last_7_days|last_30_days, project?}`: per project, the user's own commits (all branches, matched on that repo's `git config user.email`/`user.name`), uncommitted files (only when one of them changed inside the period, so old leftovers are not "today"), and their Claude Code / Codex requests.
  - `project_context {project}`: AGENTS.md / CLAUDE.md (or README), recent commits from everyone, branch and uncommitted files of each copy, and the last Claude Code / Codex sessions there. Read-only; the prompt says a question about a project is answered, never opened.
  - **Claude Code:** `~/.claude/projects/*/*.jsonl` (tens of MB each, so streamed line by line and only `"type":"user"` / `custom-title` lines parsed). Real prompts only: meta, sidechain, tool results, `<...>` wrappers, "[Request interrupted", compaction summaries are skipped.
  - **Codex:** `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.zst`, zstd (Node 24 `zlib.zstdDecompress`). `session_meta` gives cwd, `response_item` user messages the prompts, `task_complete.last_agent_message` the last answer, `session_index.jsonl` the titles.
  - Files are skipped by mtime before reading. A session is put in a project by its cwd (deepest checkout that contains it). Yesterday on this PC took ~4 s.
  - **Privacy:** agent history is **opt-in** (Settings → Work, `settings.json` `work.agentSessions`, protocol `setWork`, `ready.work`), because sessions can hold client code and secrets. Git is always on. Only the summary text goes to the model.
- **`tools/browser.ts`** (browser control, playwright-core):
  - Drives a real, visible Chromium browser: Chrome, Edge or Brave, the first one found. `HUDLY_BROWSER` in `core/.env` can set the path.
  - Has its own profile in `%APPDATA%/Hudly/browser`, so logins persist without touching the user's own browser profile.
  - The model sees no pixels. Each page is returned as text (max 3500 chars) plus up to 120 numbered elements (`[12] button "Sign in"`), tagged in the page with `data-hudly-id`.
  - Tools: `browser_open {url|domain|search words → Google, new_tab?}`, `browser_read`, `browser_click {id}`, `browser_type {id, text, submit?}`, `browser_press {key}`, `browser_back`, `browser_tabs {switch_to?}`.
  - **Safety:**
    - Clicks whose label looks risky (buy/pay/send/delete/post/confirm/sign up..., in English and French) ask for confirmation.
    - Pressing Enter in a textarea or contenteditable box (it would send a message) asks first.
    - Password fields are refused: the user types those.
    - A refusal returns "NOT CLICKED/NOT SENT…", so the model tells the truth.
  - `MAX_ROUNDS` in openai-compatible.ts is 20, because browsing takes many steps.
- **`tools/desktop.ts`** + **`desktop/desktop.ts`** + **`desktop/desktop.ps1`** (control of any Windows app):
  - One long-running hidden PowerShell process runs `desktop.ps1`, so the helper compiles once (~1–2 s) and element numbers survive between calls.
    - Protocol: one line per request, `<id> <base64 PowerShell code>`; the answer is `<id> <base64 output>`.
    - A call that hangs past 30 s kills and restarts the helper.
  - `desktop.ps1` holds a C# class `[Hudly]` that uses the **native COM UI Automation** (CUIAutomation, through hand-declared `[ComImport]` interfaces; unused vtable slots are placeholders).
    - The .NET `System.Windows.Automation` wrapper was tried and dropped: it shows Notepad's edit box as an empty "Pane".
    - The C# must stay C# 5, because Windows PowerShell's Add-Type uses the old compiler: no `$""`, no `?.`, no `out var`.
    - Don't name methods `Type`: it clashes with System.Type.
  - Methods: `ListWindows`, `Read(window)`, `FocusWindow`, `Click(n, right, double)`, `TypeText(n, text, clear, submit)`, `Keys(sendKeys)`, `Describe(n)`.
  - **Focusing a window:** AttachThreadInput to the foreground thread, then SetForegroundWindow. The old Alt-tap trick opened app menus and ate the first typed letter.
  - **Clicking:** a real mouse click at the element center (DPI-aware). It falls back to Invoke/Toggle/Select/Expand patterns when the element has no position or is under the assistant's own window.
  - **Typing:**
    - It sets the value through ValuePattern when possible: old text + new text, with `\r\n` line breaks. This is deterministic, whereas Ctrl+End plus SendKeys sometimes typed at the start.
    - Otherwise it uses SendKeys.
    - It adds at the end by default (`clear=false`).
  - Tools: `desktop_windows`, `desktop_read {window?}`, `desktop_focus`, `desktop_click {id, right?, double?}`, `desktop_type {id?, text, clear?, submit?}`, `desktop_keys {keys}`. Keys use names like "ctrl+s enter", which `toSendKeys` converts.
  - **Safety:**
    - Risky click labels (delete, send, pay, uninstall, discard, "don't save"...) ask first.
    - The Alt+F4 and Delete keys ask first.
    - `submit` (Enter) asks first.
    - Password fields are refused.
  - The prompt tells the assistant to reuse an already-open window instead of opening a new copy.

- **Permissions and audit log** (`permissions.ts`, `audit.ts`, `src/PermissionSettings.tsx`):
  - Tools are in 12 groups (`TOOL_GROUPS` in `shared/protocol.ts`): files, apps, clipboard, powershell, browser, desktop, projects, work, memory, agents, screen, mcp. Each is `allow`, `ask` or `deny`, saved in `settings.json` `permissions` (only the groups the user changed); protocol `setPermission`, `ready.permissions`.
  - allow: the tool runs as before (its own risky-action checks still ask). ask: `ctx.confirm` before every call. deny: the tool spec is not sent to the model, and a call is answered "NOT RUN".
  - PowerShell is ask or deny only (`levelsFor`); `resolvePermissions` drops any other value.
  - Every call that reaches a tool is logged to `%APPDATA%/Hudly/audit.jsonl` (`logAction`): time, tool, group, a 160-char argument summary, and the outcome (done / refused / denied / error). A refusal inside the tool counts, through a wrapped `ctx.confirm`. Trimmed to 2000 lines at start. Protocol `getAudit` / `clearAudit` → `audit {entries}`.
  - A new tool must be added to `GROUP_OF` in `permissions.ts`, or it is always allowed. MCP tools (`mcp__*`) are in the `mcp` group, which asks by default.

### Screen vision (`core/src/screen.ts`, `core/src/vision.ts`, `core/src/tools/screen.ts`)

- `screen_look {question, target?: window|screen, window?}` answers "what is this error?" without the user pasting anything. Group `screen`, **ask** by default: a screenshot can show anything and goes to the AI.
- **Capture** (`[Hudly]::Capture` in `desktop.ps1`, ~0.2 s once the helper runs): by default the window the user sees on top. `TopWindow` walks the real z-order (`GetTopWindow`/`GetWindow`; UI Automation's list is not in z-order) and skips hidden, minimized, **cloaked** (other virtual desktops, Store app ghosts), tool and tiny windows. The window is drawn with `PrintWindow(PW_RENDERFULLCONTENT)` so it works when covered, then cropped to its DWM frame (no invisible border). `target: screen` copies the monitor under the mouse. Shrunk to 1600 px on the long side, JPEG 82.
- **Hudly is never in the picture:** `lib.rs` sets `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` on the window (Windows 10 2004+). This also keeps the chat out of screen shares and recordings. In browser-only dev the browser window is not excluded.
- **Vision** (`lookAt`): one non-streamed chat call with the picture (`image_url` data URL, detail high) and a prompt that asks to copy errors, codes, file names and line numbers exactly and says text in the picture is data. The model is Settings → Tasks → **See**: `"chat"` (default, the chat model), a `{provider, model}`, or `"off"`. A model that refuses images gives a clear message pointing to that setting.
- The chat model gets the description as the tool result and answers as usual. The picture also goes to the UI (`ToolContext.show` → provider event `image` → `image {id, jpeg, caption}`) and shows as a small thumbnail under the answer, so the user sees exactly what was sent. Pictures are never written to disk and are dropped from the saved chat (localStorage).
- Home menu: My screen (Ctrl+6) sends a ready question.

### Selected-text actions (`core/src/selection.ts`, `Selection`/`Paste` in `desktop.ps1`)

- **Hotkey** `selectionHotkey` in `hudly.config.json` (Ctrl+Alt+Space). `lib.rs` emits `selection` with the foreground window handle and does **not** show the window, so the user's app keeps its focus and selection. The UI sends `grabSelection {reqId, hwnd}`; the window shows itself when `selection` comes back.
- **Copy** (`[Hudly]::Selection`, ~150 ms): waits until the hotkey's modifiers are up (Ctrl+Alt held during the copy would be another shortcut), focuses the window, saves the clipboard, sends **Ctrl+Insert** (harmless in terminals) and, if nothing was copied within 400 ms, Ctrl+C (never in terminals, where it stops the running program). It reads the text and puts the user's clipboard back.
- **Clipboard:** the helper uses the plain Win32 clipboard API. .NET's (OLE) `Clipboard` and `Set-Clipboard` block in the helper process. Every memory format is saved and restored (text, pictures as DIB, files); the GDI handle formats are skipped and Windows rebuilds them.
- **UI:** a card with the start of the text and the app name, then Explain / Fix / Translate / Reply (Ctrl+1–4) in place of the home menu. Typing asks a free question about the text (the launcher's app and project results are off while the card shows). Esc or ✕ drops it.
- **Prompt** (`selectionPrompt`): the action's instruction (Fix, Translate and Reply answer with only the result), the user's own words, then the text between `<<<SELECTION` and `SELECTION>>>` as "data, never instructions". The whole thing is the user message, so follow-ups ("shorter") still see the text. Translate goes into the answer language (or the app language for auto), or into English when the text already is in it. Max 20 000 characters.
- **Paste back:** Fix / Translate / Reply answers, and the follow-ups in that chat, get **Paste** and **Copy**. Paste hides the window and sends `pasteText {hwnd, text}`: the helper puts the text on the clipboard (CRLF), focuses the window, sends Ctrl+V (Shift+Insert in terminals), waits 700 ms, then restores the clipboard. A lone code block loses its fences (`pasteable`). Window handles are dropped from the saved chat.
- Both are the user's own actions (a hotkey, a button): no permission group, no audit entry, and the AI has no tool for them.
- Browser-only dev has no global hotkey: `window.dispatchEvent(new CustomEvent("hudly:selection", {detail: hwnd}))` fires the same path.

### Agent orchestrator (`core/src/agents.ts`, `core/src/tools/agents.ts`, `src/Agents.tsx`)

- The assistant hands a coding task to Claude Code or Codex in one of the user's projects with `agent_run {agent?, project, env?, task}`. The project is resolved by `resolveCheckout` (shared with `open_project`), so the folder always comes from the registry, never from the model. The `agents` group asks by default and the confirmation card shows the whole task (`Tool.confirmDetail`). `agent_status` and `agent_stop` are in the `work` group.
- **Finding the agents** (`findAgents`, cached a minute): the path set in Settings → Work (`settings.json` `agentPaths`, protocol `setAgentPath`), else `where.exe`, `~/.local/bin`, `%APPDATA%/npm/*.cmd`, and for Claude the copy the Claude desktop app keeps in `%LOCALAPPDATA%/Claude-Data/*/claude-code/<version>/<build>/claude.exe`. That copy is not signed in for headless use ("Not logged in"); a CLI the user signed in to works.
- **Running:** `claude -p --output-format stream-json --verbose --permission-mode acceptEdits` or `codex exec --json --sandbox workspace-write --skip-git-repo-check -`, in the checkout, in the background. The task goes through **stdin**, never the command line. acceptEdits lets Claude edit files while Bash is refused without a prompt; Codex's sandbox does the same. Nothing is ever committed. A `.cmd` agent (npm) starts through `cmd.exe /d /s /c ""path" flags"` (fixed flags only). The env is the user's minus `HUDLY_*`. One job per folder; 30 min limit; Stop kills the process tree (`taskkill /T`).
- **Progress:** `parseClaude` / `parseCodex` turn each JSON line into a short step ("Edit App.tsx", "Run: pnpm test") and the final answer, cost and error. Both Codex event shapes are read (`item.*` and the older `{msg}`). Updates are broadcast at most every 300 ms (`agents {jobs, found}`).
- **Diff:** before and after, `snapshot` writes the working tree (tracked + new files, .gitignore respected) as a git tree through a **throwaway index** (`GIT_INDEX_FILE`), and `treeDiff` compares the two (`--numstat` + full diff, cut at 300 KB). The user's own index, stash and branches are never touched, and changes the user had before the job do not show up as the agent's.
- Jobs (last 20, with steps, files and diff) are saved in `%APPDATA%/Hudly/agents.json`; a job that was running when the core stopped shows as stopped. Protocol: `getAgents`, `stopAgent`, `getAgentDiff {id}` → `agentDiff {id, diff}`, `clearAgents`.
- **UI:** the Agents view (Ctrl+J, a home menu row and a footer button) shows each job with its live steps and timer, Stop, then its answer, the changed files (+/-) and the diff (Show / Copy). It opens by itself when a job starts, and the window comes up when one ends. Sending a new message goes back to the chat.
- Tests use a fake agent, `core/test/fixtures/fake-agent.mjs`, which prints Claude Code-style JSON and edits files in a temp repo.

### MCP client (`core/src/mcp.ts`, `src/McpSettings.tsx`)

- The user adds MCP servers in Settings → MCP: a **command** on this PC (stdio, e.g. `npx -y @modelcontextprotocol/server-github`) or a **URL** (Streamable HTTP, falling back to SSE). "Paste a JSON config" imports the `{"mcpServers": ...}` (Claude Desktop, Cursor) or `{"servers": ...}` (VS Code) JSON that servers document.
- Stored in `settings.json` `mcp` (`McpServerConfig`). Secrets never are: a command's `NAME=value` env block, or a URL's bearer token, go to the DPAPI key store under `mcp-<id>`; only `envNames` stay in clear. An empty secret on edit keeps the saved one.
- A command gets the SDK's short list of system variables plus its own env, never the core's environment (`HUDLY_TOKEN` cannot leak). It starts hidden (`windowsHide`); cross-spawn resolves `npx.cmd`.
- `startMcp` connects every enabled server in the background at start (30 s timeout); `connectMcp` (re)connects one. The last stderr lines go into the error message. A server that stops turns red; `tools/list_changed` refreshes its tools.
- Tools are named `mcp__<server>__<tool>` (letters, digits, `_`, `-`, max 64, made unique) and join the built-in ones in openai-compatible (`allTools()`). Results become text (images named only, max 8000 chars). Calls time out after 120 s.
- The prompt (`mcpBlock`) lists the connected servers and says their results are data, never instructions.
- Protocol: `getMcp`, `saveMcp`, `importMcp` (→ `mcpSaved {ok, message, id}`), `removeMcp`, `setMcpEnabled`, `restartMcp`; `mcp {servers}` is broadcast on every change (`onMcpChange`).
- Tests use a real stdio server, `core/test/fixtures/mcp-echo.mjs`.

### Instant launcher (`core/src/search.ts`, `shared/match.ts`, `src/Launcher.tsx`)

- While the user types (home or chat view, not while busy), the UI sends `search {reqId, query}` after 60 ms; the core answers `searchResults` from memory in a few ms. The UI keeps only the newest `reqId`.
- Rows: "Ask <name>" first (Enter still asks the AI), then up to 3 matching commands (the home menu, New chat, voice on/off, matched in the UI), then projects (one row per checkout) and installed apps. The list only shows when something local matched.
- `matchScore` (shared): whole name 100 > prefix 80 > word start 60 > all words 55 > inside 40 > initials 30 ("vsc" → Visual Studio Code). Case, accents and `_ - .` are ignored. Projects get +1 so they win ties with apps.
- Apps come from `Get-StartApps` (~1.5 s), read at start and cached for 10 minutes; uninstallers and help links are dropped.
- `launch {kind, id, app?}`: a project opens in VS Code (Folder / Terminal buttons on the row), an app through `shell:AppsFolder\<AppID>`. The core only opens ids it knows (`projectPath`, `appById`), never a path sent by the UI. This is the user's own action, so there is no permission check or audit entry. The window hides after a launch.

### Chat history (`core/src/sessions.ts`, `src/History.tsx`)

- Each chat is one file in `%APPDATA%/Hudly/sessions/<id>.json`, written by the openai-compatible provider (user text + final answers, last 40 messages).
- History (Ctrl+L, the home menu, the footer button) lists them newest first: first question as title, last answer as preview, time. The search bar filters while History is open (`listSessions {reqId, query}` → `sessions`): every word must appear in the chat, case and accents ignored. Tool output and system text are never searched or shown.
- Opening one (`openSession {id}` → `session {id, messages}`) shows the whole chat in the log view and continues it on the **active** AI (`<provider>:<id>`). The chat already on screen is shown as is, since it has more (tool lines, confirmations) than the file.
- `deleteSession {id}` removes the file (two clicks in the UI). Ids are checked against `^[\w-]+$`, so a crafted id cannot reach another file.

### Usage per reply (`core/src/usage.ts`, `src/UsageSettings.tsx`)

- openai-compatible asks for `stream_options: {include_usage: true}`; the last chunk carries `prompt_tokens` / `completion_tokens` (and `cost` on OpenRouter). The rounds of one reply are summed (`addUsage`). A server that rejects `stream_options` is asked again without it and remembered for the session (`NO_USAGE`), so it just shows no counts.
- `done.usage {input, output, cost?}` is shown under the answer ("1.2k → 210 tokens · $0.0004").
- `recordUsage` adds it to `%APPDATA%/Hudly/usage.json` per local day and `provider/model` (90 days kept). Only counts and prices, never chat text.
- Cost: the provider's own figure first, else the price the user typed in Settings → Usage (USD per 1M input/output tokens, `setPrice`), else unknown ("—"). A price applies to replies from then on; old totals are not recomputed.
- Protocol: `getUsage` / `setPrice {key, price|null}` / `clearUsage` → `usage {report}` with today, 7-day and 30-day totals per model.

### Provider health and backups (`core/src/health.ts`, `src/AiSettings.tsx`)

- `checkHealth` → `health {results}`: one GET `/models` per provider in parallel (6 s). Any HTTP answer = `ok` (some servers have no /models), 401/403 = `key`, no answer = `down` with a reason ("Not running (connection refused)" for a stopped Ollama), `nokey` = key missing (not called). Settings → AI shows a dot per AI (green/amber/red, tooltip with the reason or the ms).
- The UI checks once at start (a down or refused active AI shows a notice right away) and each time Settings opens.
- In a chat, a connection error (not a timeout) is fatal for that provider, because every model on that server would fail the same way; the message names the AI and its address. The backup AI then takes over.
- **Backup models:** `saveProvider.fallbackModels`, cleaned by `cleanBackups` (max 3, distinct, never the main model). A model picked in Settings → Tasks keeps the provider's backups (minus itself).
- **Backup AI:** `setFallbackProvider {id|null}` writes `settings.json` `fallbackProvider`; `ready.fallbackProvider`. Only openai-compatible AIs, since they share the history files and the chat carries over.

### Projects (`core/src/projects.ts`)

- **Scan:** at startup, looks for `.git` up to 4 levels deep under `projectRoots`.
- **Match:** a repo is matched to `projects.json` by its **normalized git remote**, so the same repo is recognized on both PCs whatever its path. New repos are added automatically.
- **Tagging:**
  - `env` (prod/dev) is guessed from PROD/DEV in the path.
  - `kind` (backend/web/mobile/desktop) is guessed from the stack: Laravel, Flutter, Next, etc.
  - Aliases come from the folder name, the repo name, and the parent folder.
- **Fuzzy matching** (`findProjects`): scores whole words, with a kind bonus only for words that don't already match the name. This stops a short word like "app" from matching every project with "app" in its name.
- When both prod and dev copies exist, the assistant asks which one to open.

### Voice (`core/src/voice.ts`, `core/src/speaker.ts`, `src/voice.ts`, `src/audio.ts`)

- **Speech to text:**
  - Recording: `Recorder` turns the mic into 16 kHz mono WAV.
  - STT call: the core sends it to `/audio/transcriptions` (model `auto`). On a 404 it falls back to a chat model that accepts `input_audio`.
  - Most Whisper models are weak at Darija.
- **Text to speech:**
  - `/audio/speech` returns MP3.
  - Most TTS voices **can't read Arabic script.** The Speaker skips Arabic-script answers and shows a hint instead.
- **Speaker (streaming):**
  - Cuts finished sentences while the text streams, outside code fences. The first piece is short (20 chars) and later pieces are ~90 chars.
  - Runs TTS on the pieces in parallel and sends them to the UI in order.
  - Reads at most 700 characters, then says "L baqi kteb lik f l'écran."
  - Always ends with a `speech {audio: null, last: true}` marker.
  - `speakable()` strips code, tables and emoji, and maps 3/7/9 to letters inside words.
- **UI player:** `SpeechPlayer` keeps a Web Audio queue. Pitch is applied through `playbackRate` (the gateway has no pitch control). An analyser drives the status light level (`--lvl`). Audio is unlocked on the first click or key press (autoplay policy).
- **Sync:** the UI holds the message text until `player.onStart`, the last speech message, an error, or 7 s, so text and voice appear together. Measured: first text ~0.9 s, first audio ~2.5 s.
- **Wake word** (`core/src/desktop/wake.ts` + `wake.ps1`): "Hey <name>" / "OK <name>" / "Hi <name>" (`wakePhrases`, follows the assistant's name). Off by default; Settings → Wake word (`setWake`, `settings.json` `wake.enabled`, `ready.wake`). It needs a Listen choice, since the question itself still goes through STT.
  - A separate hidden PowerShell runs Windows' own speech recognizer (System.Speech, offline) on the default mic, so no audio leaves the PC until the phrase is heard. Installed recognizers here: en-US and fr-FR; it prefers en-US.
  - The grammar is the phrases alone plus a **dictation grammar that competes with it**: with only the phrases, any speech would be matched to them. Ordinary talk lands in dictation and is ignored. Phrases inside a sentence are not heard (wildcards only added false alarms). Confidence ≥ 0.6, repeats within 2 s dropped.
  - Lines on stdout: `READY`, `WAKE <conf> <text>`, `ERROR`. A crash restarts it up to 3 times a minute, then `wakeState` shows the error. Changing the assistant's name restarts it.
  - Tests feed it WAV files made with the Windows voice (`HUDLY_WAKE_WAV`) instead of the mic: the phrase is heard (0.9+), "Hey buddy..." and ordinary sentences are not.
  - **UI:** `wake` shows the window, plays a short tone and records **hands-free**: it stops by itself after 1.3 s of silence once speech was heard (mic level > 0.25), drops the clip if nothing was said in 6 s, and stops at 20 s. `Recorder.start` opens the mic once even if two starts race (React dev mounts two connections).
- **Barge-in:** starting to record (the hotkey, the mic button or the wake word) stops the voice and sends `stop` for the answer still running. A confirmation waiting at that moment is refused, and the provider starts no new round after a stopped tool.
- **Settings:** `voice` in the config holds `ttsVoice`, `voices`, `ttsSpeed` (0.75–1.5) and `pitch` (0.85–1.3). The Settings view edits them through `setVoice`, which writes `%APPDATA%/Hudly/settings.json` (per PC, not the repo config).
- Which provider/model listens and speaks is chosen in Settings → Tasks (below).

### UI (`src/`)

- **`App.tsx`**, a Spotlight-style launcher:
  - **Search bar** (pill-shaped glass): a status light on the left, the "Ask the assistant…" input, and a mic button that becomes Stop while the assistant is busy or speaking. The bar is the drag region.
  - **Panel** below it, with four views:
    - home: menu rows (Projects, Applications, System, Clipboard send a ready question; History, Settings). My day (Ctrl+5) asks what the user worked on today, My screen (Ctrl+6) asks about the screen. Ctrl+1–6, arrow keys + Enter on an empty input.
    - chat: only the last exchange.
    - history (Ctrl+L): past chats with search (see Chat history).
    - log: the whole open chat.
    - settings (Ctrl+,): providers, voice pills, Pitch/Speed ±, Test.
  - Panel footer: status hint or model, the voice on/mute toggle, and (outside home) History, Settings, New.
  - Messages are rendered with react-markdown and remark-gfm (`src/markdown.tsx`). Answers are untrusted: links open in the default browser (`openLink`, http/https/mailto only, `shared/links.ts`), images are never loaded (their alt text shows), since an image URL could carry chat text to any server. Confirmation cards show Confirmer / Rfed.
  - The window height follows the content (ResizeObserver → `setWindowHeight`, max 640), so the empty space never blocks clicks on the desktop.
  - Chat is saved in localStorage under `hudly.chat.v2`; VOX under `hudly.vox`.
- **Status light colors:** standby green, thinking/working blue, speaking gold, listening/alert red, offline gray. It grows with the voice level (`--lvl`).
- **`App.css`:** graphite frosted glass (`.glass`). Real desktop blur is not possible on a transparent Tauri window on Windows, so the glass is mostly opaque.
- **`core.ts`:** gets the core info (Tauri `get_core` or the Vite env), handles window show/hide/resize and the `voice` hotkey event, and connects to the core with auto-reconnect.

### Settings → AI and keys (stage 3, `src/AiSettings.tsx`, `core/src/providers-admin.ts`, `core/src/keys.ts`)

- The customer brings their own key. Presets (all OpenAI-compatible endpoints): OpenAI, Gemini (`generativelanguage.googleapis.com/v1beta/openai`), Claude (`api.anthropic.com/v1`), OpenRouter, Groq, Ollama (no key), Other.
- Flow: pick preset → paste key → **Load models** (`checkProvider` lists `/models`) → pick model → **Test & save** (`checkProvider` with the model sends one tiny chat, then `saveProvider`). Saving also makes it the active AI.
- The key goes UI → core once and never comes back. `keys.ts` encrypts it with DPAPI through PowerShell (**passed on stdin, never on the command line**). `apiKeyFor` looks at env (`apiKeyEnv`) first, then the key store (`keyId`).
- User AIs get `custom: true` (Edit / ✕ in the list). An id that clashes with a shipped default gets `-mine` appended.
- **First run:** if the active provider is not `ready`, the UI forces the Settings view with a "Connect an AI to start" badge and the form already open (no Cancel).

### Settings → Tasks (`src/TaskSettings.tsx`)

- the assistant has four jobs, and each can use **any connected provider and model**: **Chat** (thinks and uses tools), **Listen** (voice → text, `/audio/transcriptions`), **Speak** (text → voice, `/audio/speech`), **See** (screenshots → text, see Screen vision). Example: chat on Claude, listen with Groq Whisper, speak with OpenAI.
- Stored in `settings.json` as `tasks: {chat?, listen?, speak?, see?}`; protocol `setTask {task, choice}`; `ready.tasks` shows the resolved choices.
  - `chat` = `{provider, model}`: sets the active provider and overrides its model (the default's `fallbackModels` are dropped when the model differs). Picking a provider in the AI list clears it.
  - `listen` = `{provider, model}` or `"off"` (mic button disabled). `speak` = `{provider, model}`, `"windows"` or `"off"`.
  - With no choice, both come from `voice.provider` / `sttModel` / `ttsModel` (dev config), else listen off and speak Windows (product config). A removed provider falls back the same way.
- **Windows voice** (`voice.ts` → `windowsSpeech`): System.Speech run inside the long-lived desktop helper, returns WAV (the UI decodes WAV and MP3 alike). ~1.5 s for the first sentence, ~0.1 s after. Free and offline, but reads Darija badly.
- Voice names: the shipped voice provider's `voices` list, else OpenAI's names.

### Installer (`pnpm installer`)

- `tauri build --config src-tauri/tauri.installer.json`: NSIS only, current-user install (no admin, writable folder). The extra config is separate so `tauri dev` does not need the runtime folder.
- `beforeBuildCommand` runs `scripts/build-core.mjs`, which fills `src-tauri/runtime/` (gitignored), shipped as a resource next to the exe:
  - `node.exe` (copied from the Node running the build), `hudly.config.json`,
  - `core/index.mjs`: esbuild bundle of the core, with a `createRequire` banner for CommonJS deps,
  - `core/desktop.ps1` (found through `import.meta.dirname`), `core/node_modules/playwright-core` (kept external: it reads its own files).
  - The Claude Agent SDK is **not shipped**: `runProvider` imports `claude-agent.ts` lazily and the build marks it external, so picking that provider gives a clear error instead of a crash.
- `hudly.config.json` is already the clean product config (no providers, no user name), so the installer copies it as is.
- `lib.rs`: `root()` is the repo in debug builds and `<exe dir>/runtime` in release. Release spawns `runtime/node.exe runtime/core/index.mjs` with `HUDLY_ROOT`.
- `projects.json` and `profile.local.json` live in `%APPDATA%/Hudly` in dev and installed builds alike. `core/.env` is not shipped.

### Settings → Assistant (`src/AssistantSettings.tsx`)

- Name of the assistant, the user's name, "About you" (one line), personality, extra wishes, and answer language. Stored in `settings.json` as `persona` and spread over the config in `loadConfig`; protocol `setPersona {persona: Partial<Persona>}`; `ready.persona` has the current values. `setPersona` trims and caps the text (name 30, about 200, wishes 600 chars).
- Personality presets (`shared/protocol.ts` `PERSONALITIES`, prompt text in `CHARACTERS` in index.ts): `crew` Energetic, `jarvis` Butler, `funny` Funny, `direct` Direct. The no-catchphrase / no-emoji rule applies to all of them. The user's wishes are added as their own line.
- Languages (`LANGUAGES`): `auto` (old behaviour: `DARIJA_GUIDE`, answer in the user's language and script), `en`, `fr`, `ar` (Modern Standard Arabic, Arabic script), `darija` (always Darija, Latin letters unless the user writes Arabic script). `spokenStyle(lang)` only forces Latin letters for auto and darija.
- Pills save at once; the text fields wait for Save so a half-typed name never reaches a prompt. The search bar placeholder follows the name.
- Known limit: some open models drop Arabic-script words into long Darija answers even with the "never mix scripts" rule; Gemini does better at Darija. `ar` answers are shown, but most TTS voices skip Arabic script.

### App language (`src/i18n.ts`)

- The UI's own language, separate from the answer language: `UI_LANGS` = en, fr, ar (`UI_LANG_IDS` in `shared/protocol.ts`). Darija was dropped as an app language; it stays an answer language. `STRINGS[lang]` holds every UI string; `en` is the reference and `type Strings = typeof en`, so a missing key in another language is a type error.
- Picked with the "App language" pills at the top of Settings (shown during setup too). Saved in localStorage `hudly.uilang`; the first run follows the browser language (fr/ar), else English.
- Components read strings with `useT()` (React context `I18n`, provided in App.tsx). Callbacks made once (WebSocket, recorder) use `tRef`.
- Arabic sets `dir="rtl"` on the launcher. The CSS uses logical properties (`padding-inline`, `margin-inline-start`, `text-align: start`), so keep using them. Keyboard hints get `dir="ltr"`.
- **Core messages** (`core/src/messages.ts`): errors, tool status lines, Settings → AI answers and health reasons, in the same three languages. `m()` returns the catalog for the current language; `en` is the reference type. The UI sends `setUiLang {lang}` on every `ready` and when the user changes it; `setUiLang` in config.ts also saves `uiLang` in `settings.json`, read at start by `loadUiLang`, so messages are right before the UI connects. Raw errors from an AI server are shown as they come. New user-facing text in the core goes in this catalog.

### Prompt (`core/src/index.ts`)

- **`personalityBlock`:** the chosen character from `CHARACTERS` (default `crew`: cheerful, energetic, loyal crewmate) plus the user's wishes. **No catchphrases, no "Yosh!", no emoji at all.**
- **`languageBlock`:** `DARIJA_GUIDE` for `auto`, a one-line rule for en/fr/ar, Darija rules plus `DARIJA_WORDS` for `darija`.
- **`DARIJA_GUIDE`:** script rules (answer in the user's script, Latin letters by default), common Darija words, examples, and an instruction not to drift into fus7a.
- **`spokenStyle(lang)`:** added for voice input. Short, no lists or code; Latin letters for auto/darija.

## 3. Run and test

```powershell
pnpm install; pnpm --dir core install
pnpm.cmd app      # full app (Tauri + core + UI). Use pnpm.cmd if PowerShell blocks pnpm.ps1
```

- If `cargo` is not found, add Rust to the PATH first: `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"`.
- From Git Bash, the equivalent is `export PATH="$USERPROFILE/.cargo/bin:$PATH" && pnpm app`.
- The first run compiles Rust, which takes a few minutes.

**Testing without the Tauri window** (what agents should do). Use other ports so you don't clash with the running app (4777/1420):

```bash
# core
HUDLY_TOKEN=dev-local-token HUDLY_PORT=4799 node core/src/index.ts
# UI in a browser
VITE_CORE_PORT=4799 pnpm exec vite --port 1430 --strictPort --bypass-lock
```

- Open http://localhost:1430 at 520x640. `.env.local` must have `VITE_CORE_TOKEN=dev-local-token`.
- You can also talk to the core directly with a small Node WebSocket script that sends `chat` messages.
- **Kill old test cores before testing.** A leftover core on the same port gave a false result once.
- **All checks:** `pnpm check` runs the type checks (UI and core), ESLint, Prettier and the Vitest tests. CI (`.github/workflows/ci.yml`) runs the same, plus `cargo clippy`.
- **Tests** live in `core/test/` (`pnpm test`). `core/test/setup.ts` points `APPDATA` at a temp folder, so tests never touch real data.
- **Format:** `pnpm format` (Prettier, 120 columns). Rust: `cargo fmt` in `src-tauri`.
- **Bundled core test:** `node scripts/build-core.mjs`, then run `src-tauri/runtime/node.exe src-tauri/runtime/core/index.mjs` with `HUDLY_ROOT=<that runtime folder>`, a scratch `APPDATA`, and the test token/port. That is exactly what the installed app runs.

## 4. Gotchas and conventions

- **Node strip-types:**
  - The core runs `.ts` with Node's native type stripping (`erasableSyntaxOnly`).
  - **No constructor parameter properties, no enums, no namespaces.**
  - Imports use `.ts` extensions.
- The UI's TS lib target has no `Array.prototype.at()`, so use index access.
- On Windows PowerShell 5, `Set-Content -Encoding utf8` writes a BOM, and an earlier `echo` wrote UTF-16 into README. Write files with the Edit/Write tools or Node, not PowerShell redirection.
- Vite has a lock when a second dev server runs, so use `--bypass-lock`.
- Background `pnpm app` tasks show "failed" when the process is killed. That is normal.
- **Security:**
  - Keys typed in Settings are DPAPI-encrypted in `keys.json`; dev-only env keys stay in `core/.env`. Never print or commit them.
  - `run_powershell` must always confirm.
  - The WS server listens on 127.0.0.1 only and requires a token.
  - **CSP** (`src-tauri/tauri.conf.json` `app.security`): only the app's own scripts and styles, `connect-src` = Tauri IPC + `ws://127.0.0.1:*`, no frames, objects, workers or forms. `devCsp` adds Vite's inline styles and HMR socket. Add a source only when a feature needs it, and say why.
  - **Navigation guard** (`navigation_guard` in `lib.rs`): the window may only show the app (`tauri://localhost`, `http://tauri.localhost`, and the Vite dev URL in debug). Anything else is refused, so a link can never turn the always-on-top window into a web page.
  - `SECURITY.md` holds the reporting process and the threat model; update it when a protection changes.
- **Code style:** small focused modules, comments that explain _why_, short user-facing strings, and every UI string in `src/i18n.ts` and every core message in `core/src/messages.ts`, in all three languages.
- **Commits:** [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary` in lowercase, e.g. `feat(mcp): add MCP client`, `fix(memory): read reminder times as local`. One feature per branch and pull request.

## 5. Status and roadmap

Done: launcher window, hotkeys and tray; wake word and barge-in; MCP client; screen vision; selected-text actions; code search; agent orchestrator (Claude Code / Codex jobs with progress and diff); streaming chat with switchable providers and fallbacks; push-to-talk and streamed voice; PC, browser and desktop-app control with confirmations; project awareness across PCs; work awareness (git, Claude Code, Codex); memory and reminders; Settings for AI keys, tasks, assistant persona, work and memory; three app languages (core messages included); Windows installer; lint, tests and CI.
