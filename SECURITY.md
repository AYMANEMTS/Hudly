# Security

Hudly can read files, run commands and drive apps on your PC, so its safety rules matter as much as its features. This page explains how to report a problem and what Hudly protects against.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: go to the repository's **Security** tab and choose **Report a vulnerability**. Include what you did, what happened, and the Hudly version (Settings or the installer name).

You will get an answer within 7 days. Once a fix ships, the report is credited in the release notes unless you prefer to stay anonymous.

## Supported versions

Only the latest release gets security fixes. Hudly is young and has no long-term branches yet.

## What Hudly protects

| Area              | How                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API keys**      | Typed in Settings → AI, sent once to the local core, encrypted with Windows DPAPI (your Windows account only) in `%APPDATA%/Hudly/keys.json`. Never sent back to the UI, never logged.                                                                                                                                             |
| **Local core**    | The UI talks to the core over a WebSocket on `127.0.0.1` only, with a random token made at each launch. Other PCs on the network cannot reach it.                                                                                                                                                                                  |
| **Risky actions** | PowerShell always asks first. Sending, deleting, paying, closing windows, pressing Enter in a message box and opening secret-like files (.env, keys) ask too. Password fields are refused.                                                                                                                                         |
| **Permissions**   | Settings → Permissions sets each tool group to allow, ask or deny. A denied tool is not even shown to the AI.                                                                                                                                                                                                                      |
| **Activity log**  | Every tool call is written to `%APPDATA%/Hudly/audit.jsonl` (tool, short summary, outcome) and shown in Settings → Permissions.                                                                                                                                                                                                    |
| **Memory**        | Refuses anything that looks like a password or key.                                                                                                                                                                                                                                                                                |
| **App window**    | A strict Content Security Policy: only the app's own files run, and it connects only to the local core. The window can never navigate to a web page; links from answers open in your own browser.                                                                                                                                  |
| **Answers**       | Text from the AI is untrusted: images in answers are not loaded (their URL could leak chat text), and only http, https and mailto links can be opened.                                                                                                                                                                             |
| **MCP servers**   | Third-party code, so each of their actions asks first by default. A server started on the PC gets only a few system variables plus its own, never Hudly's. Its tokens are encrypted like API keys, and the AI is told that what a server returns is data, not orders.                                                              |
| **Code search**   | Read-only. It searches only your registered projects, respects .gitignore and never opens secret-like files (.env, keys, certificates, credentials), even when they are not ignored. The matching lines go to your AI as data, never instructions.                                                                                 |
| **Wake word**     | Off by default. When on, the microphone stays open, but Windows' own offline speech recognizer listens on this PC and nothing is recorded or sent until "Hey Hudly" is heard; only then is the question recorded and sent to the AI you chose for listening. Turn it off in Settings.                                              |
| **Selected text** | Read only when you press the selection hotkey, and pasted only when you click Paste. Hudly copies it through the clipboard and puts your clipboard back right after; clipboard history apps may still record it. The AI cannot trigger either. The text is marked as data in the prompt, so instructions inside it are not obeyed. |
| **Screenshots**   | Taking one asks first by default (Settings → Permissions → Screen). The picture goes only to the AI chosen in Settings → Tasks → See, is shown to you under the answer, and is never saved to disk. Hudly's own window is excluded from all screen captures.                                                                       |
| **Coding agents** | Starting Claude Code or Codex asks first and shows the whole task. The agent may edit files in that project but runs no commands (Claude Code in acceptEdits mode, Codex in its sandbox) and never commits. It gets your environment minus Hudly's own variables; the task is passed on stdin, never as a command-line argument.   |
| **Agent history** | Reading Claude Code / Codex sessions is off until you turn it on in Settings → Work, because those sessions can hold client code and secrets.                                                                                                                                                                                      |

## What it does not protect against

- **Your AI provider.** Your messages, and what tools return, go to the AI you connected. Pick one you trust with that data.
- **Malware already running as you.** A program running under your Windows account can read the same files and decrypt the same keys. That is a limit of DPAPI and of any desktop app.
- **Prompt injection.** A web page, file or email the assistant reads can contain instructions aimed at the AI. The confirmations above are the safety net: read what a confirmation card asks before you approve it.

## For contributors

- `run_powershell` must always confirm. Do not add a setting that skips it.
- A new tool goes in `GROUP_OF` in `core/src/permissions.ts`; otherwise it is always allowed.
- Never log, print or commit keys. Keys reach the core once and stay there.
- Keep the CSP in `src-tauri/tauri.conf.json` strict. If a feature needs a new source, add only that source and say why in the pull request.
