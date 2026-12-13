# Hudly

**An open-source AI desktop assistant for developers on Windows.**
Press a hotkey, type or talk, and Hudly answers, acts on your PC, and knows what you are working on.

Bring your own AI: OpenAI, Gemini, Claude, OpenRouter, Groq, Ollama, or any OpenAI-compatible API.
Everything else stays on your machine.

## What it does

- **Lives behind a hotkey.** Alt+Space opens a Spotlight-style launcher from any app. Type a few letters to open a project, an app or a command instantly, or ask the AI. Hold Alt+Shift+Space to talk, or turn on the wake word and just say "Hey Hudly". Talking over an answer stops it.
- **Talks and listens.** Answers are spoken sentence by sentence while the text streams. Voice is optional: chat works on its own.
- **Knows your work.** "What did I do today?", "make my standup", "where am I on the shop API?" Hudly reads your own git commits across all your repos and, if you allow it, your Claude Code and Codex sessions.
- **Knows your projects.** Finds every git repo on the PC, recognises the same repo on another PC by its remote, and opens it in VS Code, Explorer or a terminal.
- **Acts on the PC.** Opens apps, files and sites, reads and writes the clipboard, runs PowerShell, drives a real browser, and uses any Windows app through UI Automation.
- **Searches your code.** "Where is the payment webhook handled?" Hudly searches all your projects (ripgrep, or git grep) and answers with the files and lines. Read-only, and secret files such as .env are never searched.
- **Works on what you selected.** Select text in any app and press Ctrl+Alt+Space: explain it, fix it, translate it or write a reply, then paste the result back in its place with one click.
- **Sees your screen.** "What is this error?" Hudly takes a picture of the window you are looking at (never of itself), a vision model reads it, and you get the answer. It asks before each picture and shows you what it sent.
- **Hands off coding.** "Ask Claude Code to add tests to the shop API": Hudly starts Claude Code or Codex in that project, shows each step live, and when it is done the files it changed and the full diff. It edits files but runs no commands and never commits; you review first.
- **Uses your other tools.** Connect any MCP server (GitHub, Jira, Slack, databases...) in Settings → MCP, or paste the JSON config a server documents. Hudly asks before each of its actions.
- **Remembers.** Facts, preferences and reminders ("remind me tomorrow at 10 to send the invoice") stay between chats. You see and delete everything in Settings → Memory.
- **Asks first.** Anything risky (PowerShell, sending, deleting, paying, closing a window) waits for your OK. Passwords and keys are never typed or stored by the assistant.
- **Speaks your language.** The app in English, French or Arabic (right to left); answers in those and in Moroccan Darija.

## Shortcuts

| Shortcut                 | What                                                                        |
| ------------------------ | --------------------------------------------------------------------------- |
| **Alt+Space**            | Show or hide Hudly                                                          |
| **Hold Alt+Shift+Space** | Talk; release to send. Works from any app                                   |
| **Ctrl+Alt+Space**       | Explain, fix, translate or reply to the text selected in any app            |
| **Ctrl+1–6**             | Quick actions: Projects, Applications, System, Clipboard, My day, My screen |
| **Ctrl+L**               | Past chats: search, open and continue one                                   |
| **Ctrl+,**               | Settings                                                                    |
| **Ctrl+N**               | New chat                                                                    |
| **Esc**                  | Stop the voice, cancel a recording, or hide                                 |

Hudly lives in the system tray. The hotkeys are set in `hudly.config.json` (restart after changing them).

## Getting started

Requirements: Windows 10 or 11, [Node.js 24](https://nodejs.org), [pnpm](https://pnpm.io), and Rust with the C++ build tools (for [Tauri](https://tauri.app)):

```powershell
winget install --id Rustlang.Rustup -e
```

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Then install the dependencies and start the app:

```powershell
pnpm install; pnpm --dir core install
```

```powershell
pnpm.cmd app
```

The first run compiles the Rust side, which takes a few minutes. Hudly then opens Settings → AI: pick a provider, paste your key, load the models, and **Test & save**.

## Settings

| Section         | What you set                                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI**          | The AIs you connected, whether each can be reached, backup models, and a backup AI. Keys are encrypted with Windows DPAPI: only your Windows account reads them |
| **Tasks**       | Which AI and model chats, listens (speech to text), speaks (text to speech, or the Windows voice) and sees (screenshots; by default the chat model)             |
| **Assistant**   | Its name, your name, one line about you, personality, extra wishes, and the answer language                                                                     |
| **Voice**       | Voice, speed and pitch                                                                                                                                          |
| **MCP**         | Servers whose tools the assistant can use: a command on this PC or a URL. Tokens are encrypted; each action asks first by default                               |
| **Work**        | Whether Hudly may read your Claude Code and Codex history (off by default; git is always used), and where Claude Code and Codex are if not found by themselves  |
| **Memory**      | Everything Hudly remembers, with a delete button for each item                                                                                                  |
| **Permissions** | Allow, ask or block each kind of action, and the log of every action taken                                                                                      |
| **Usage**       | Tokens per model for today, 7 and 30 days, and the cost when the AI reports it or you set the price                                                             |

## Your data

Everything Hudly writes stays in `%APPDATA%\Hudly`:

| File                 | What                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------- |
| `settings.json`      | Your choices from Settings, layered over the shipped `hudly.config.json`               |
| `keys.json`          | API keys, encrypted with DPAPI                                                         |
| `memory.json`        | What the assistant remembers                                                           |
| `sessions/`          | Chat history                                                                           |
| `audit.jsonl`        | Log of every action the assistant took or tried                                        |
| `agents.json`        | The last 20 coding tasks given to Claude Code / Codex: steps, answer and diff          |
| `usage.json`         | Token counts per day and model, and the prices you set (no chat text)                  |
| `projects.json`      | Your projects: name, git remote, aliases, stack. Copy it to another PC to keep aliases |
| `profile.local.json` | This PC: `profile`, `projectRoots` (where to look for repos) and where each repo is    |
| `browser/`           | The browser profile Hudly drives, so you stay logged in to sites                       |

Hudly looks for repos 4 levels deep under `projectRoots` (by default `~/DEV`, `~/Documents`, `~/Desktop`, `~/source/repos` and `~/projects`). To add your own folders:

```json
{ "profile": "work", "projectRoots": ["D:\\code", "~/DEV"] }
```

## How it works

```
Tauri window (React UI)  ──WebSocket on 127.0.0.1──►  core (Node 24)  ──►  your AI provider
  src/                      token per launch            core/src/
  src-tauri/ (hotkeys, tray, starts the core)
```

- `src/`: the launcher UI (React 19, Vite).
- `src-tauri/`: the window, global hotkeys, tray, and the process that starts the core.
- `core/`: the assistant: prompt, providers, tools, voice, memory, projects and work history. Runs TypeScript directly on Node 24.
- `shared/protocol.ts`: every message between the UI and the core.

The full design notes, decisions and gotchas are in [AGENTS.md](AGENTS.md).

## Development

```powershell
pnpm check
```

runs the type checks, ESLint, Prettier and the tests. CI runs the same on every push and pull request, plus `cargo clippy`.

To work on the UI in a normal browser, start the core and Vite separately:

```bash
HUDLY_TOKEN=dev-local-token HUDLY_PORT=4799 node core/src/index.ts
VITE_CORE_PORT=4799 pnpm exec vite --port 1430 --strictPort
```

with `VITE_CORE_TOKEN=dev-local-token` in `.env.local`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org), e.g. `feat(memory): add reminders`.

### Build the installer

```powershell
pnpm.cmd installer
```

This makes `src-tauri/target/release/bundle/nsis/Hudly_<version>_x64-setup.exe`. It carries its own Node and installs for the current user, with no admin rights.

## Security

See [SECURITY.md](SECURITY.md) for what Hudly protects, its limits, and how to report a vulnerability privately.

## License

[MIT](LICENSE)
