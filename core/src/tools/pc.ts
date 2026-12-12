// Tools that let the assistant see and act on this Windows PC.
// Read-only tools run directly. Anything that runs arbitrary commands (or reads secrets)
// asks the user first through ctx.confirm, which shows Confirm / Refuse in the chat.

import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { cpus, freemem, homedir, hostname, totalmem, uptime } from "node:os";
import { basename, join, resolve } from "node:path";
import { m } from "../messages.ts";

export interface ToolContext {
  /** Asks the user in the chat; resolves false if refused, stopped or ignored. */
  confirm(title: string, detail: string): Promise<boolean>;
  signal: AbortSignal;
  /** Shows a picture the tool used (JPEG, base64) under the answer, so the user sees what was sent. */
  show?(jpeg: string, caption: string): void;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Short status line shown in the chat while it runs. */
  label(args: Record<string, unknown>): string;
  /** What the confirmation card shows when the user must approve the call (default: a short argument summary). */
  confirmDetail?(args: Record<string, unknown>): string;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

const MAX_OUTPUT = 8000;

export function truncate(text: string, max = MAX_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters cut)` : text;
}

/** Runs a PowerShell command; output is UTF-8, stdout and stderr together. */
export function powershell(
  command: string,
  signal: AbortSignal,
  timeoutMs = 60_000,
): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; ${command}`,
      ],
      { windowsHide: true, signal, timeout: timeoutMs },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (err) => done({ code: -1, output: output + String(err) }));
    child.on("close", (code) => done({ code, output: output.trim() }));
  });
}

/** Accepts ~, %VARS% and relative paths (from the home folder). */
function expandPath(raw: unknown): string {
  let p = String(raw ?? "").trim() || "~";
  p = p.replace(/%([^%]+)%/g, (_, name: string) => process.env[name] ?? `%${name}%`);
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = join(homedir(), p.slice(1));
  return resolve(homedir(), p);
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

const SECRET_FILE = /(^\.env(\..*)?$)|id_rsa|id_ed25519|\.pem$|\.key$|credentials|secrets?\./i;

export const PC_TOOLS: Tool[] = [
  {
    name: "list_apps",
    description: "List the apps that have an open window on the PC right now (name, window title, process id, memory).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.openApps,
    async run(_args, ctx) {
      const { output } = await powershell(
        "Get-Process | Where-Object { $_.MainWindowTitle } | Sort-Object Name | " +
          "Select-Object Name, Id, MainWindowTitle, @{n='MemoryMB';e={[math]::Round($_.WorkingSet64/1MB)}} | ConvertTo-Json -Compress",
        ctx.signal,
      );
      return output || "No app with an open window.";
    },
  },
  {
    name: "system_info",
    description: "PC status: CPU load, RAM, disk space per drive, battery, uptime, machine name.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.pcStatus,
    async run(_args, ctx) {
      const { output } = await powershell(
        "$cpu=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; " +
          "$disks=Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,1)}}, @{n='SizeGB';e={[math]::Round($_.Size/1GB,1)}}; " +
          "$bat=Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining, BatteryStatus; " +
          "@{cpuLoadPercent=$cpu; disks=$disks; battery=$bat} | ConvertTo-Json -Compress -Depth 4",
        ctx.signal,
      );
      return JSON.stringify({
        machine: hostname(),
        cpu: `${cpus()[0]?.model} (${cpus().length} threads)`,
        ramUsedGB: +((totalmem() - freemem()) / 1e9).toFixed(1),
        ramTotalGB: +(totalmem() / 1e9).toFixed(1),
        uptimeHours: +(uptime() / 3600).toFixed(1),
        details: output,
      });
    },
  },
  {
    name: "list_files",
    description:
      "List a folder's contents (folders first, with file sizes). Accepts ~, %VARS% and absolute paths. Defaults to the home folder.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Folder path, e.g. ~/Desktop or C:\\Projects" } },
      additionalProperties: false,
    },
    label: (a) => m().tools.lookingIn(String(a.path ?? "~")),
    async run(args) {
      const dir = expandPath(args.path);
      const entries = await readdir(dir, { withFileTypes: true });
      const rows = await Promise.all(
        entries.slice(0, 300).map(async (e) => {
          if (e.isDirectory()) return { name: `${e.name}/`, dir: true, size: "" };
          const s = await stat(join(dir, e.name)).catch(() => null);
          return { name: e.name, dir: false, size: s ? `${Math.ceil(s.size / 1024)} KB` : "?" };
        }),
      );
      rows.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      const more = entries.length > 300 ? `\n… and ${entries.length - 300} more` : "";
      return `${dir}\n${rows.map((r) => `${r.name}${r.size ? `  ${r.size}` : ""}`).join("\n")}${more}`;
    },
  },
  {
    name: "read_file",
    description: "Read a text file (code, notes, logs, config...). Returns up to 20,000 characters.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "File path" } },
      required: ["path"],
      additionalProperties: false,
    },
    label: (a) => m().tools.reading(basename(String(a.path ?? ""))),
    async run(args, ctx) {
      const file = expandPath(args.path);
      if (SECRET_FILE.test(basename(file))) {
        const ok = await ctx.confirm("The assistant wants to read a file that may hold secrets", file);
        if (!ok) return "The user refused to share this file.";
      }
      const s = await stat(file);
      if (s.size > 5 * 1024 * 1024) return `File is ${Math.round(s.size / 1e6)} MB, too big to read.`;
      const text = await readFile(file, "utf8");
      if (text.includes("\u0000")) return "This is a binary file, not text.";
      return truncate(text, 20_000);
    },
  },
  {
    name: "open",
    description:
      "Open an app, a file, a folder or a URL, like double-clicking it. Examples: 'chrome', 'code', 'notepad', 'C:\\Projects', 'https://github.com'.",
    parameters: {
      type: "object",
      properties: { target: { type: "string", description: "App name, path or URL" } },
      required: ["target"],
      additionalProperties: false,
    },
    label: (a) => m().tools.opening(String(a.target)),
    async run(args, ctx) {
      const target = String(args.target ?? "").trim();
      const isPathOrUrl = /^[a-z]+:\/\//i.test(target) || /[\\/]/.test(target) || target.startsWith("~");
      const what = isPathOrUrl && !/^[a-z]+:\/\//i.test(target) ? expandPath(target) : target;
      const { code, output } = await powershell(`Start-Process -FilePath ${psQuote(what)}`, ctx.signal, 20_000);
      return code === 0 ? `Opened ${what}.` : `Could not open ${what}: ${output}`;
    },
  },
  {
    name: "read_clipboard",
    description: "Read the text currently in the clipboard.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.readClipboard,
    async run(_args, ctx) {
      const { output } = await powershell("Get-Clipboard -Raw", ctx.signal);
      return truncate(output) || "The clipboard is empty.";
    },
  },
  {
    name: "write_clipboard",
    description: "Put text in the clipboard so the user can paste it.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    label: () => m().tools.writeClipboard,
    async run(args, ctx) {
      const b64 = Buffer.from(String(args.text ?? ""), "utf8").toString("base64");
      const { code, output } = await powershell(
        `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')))`,
        ctx.signal,
      );
      return code === 0 ? "Copied to the clipboard." : `Failed: ${output}`;
    },
  },
  {
    name: "run_powershell",
    description:
      "Run a PowerShell command on the PC and get its output: close an app, start a script, git, npm, settings, anything. " +
      "The user sees the command and must approve it first, so explain why in 'reason'. Prefer the other tools when they fit.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The PowerShell command" },
        reason: { type: "string", description: "One short line: what it does and why, in the user's language" },
      },
      required: ["command", "reason"],
      additionalProperties: false,
    },
    label: (a) => m().tools.powershell(String(a.command ?? "").slice(0, 60)),
    async run(args, ctx) {
      const command = String(args.command ?? "");
      const ok = await ctx.confirm(String(args.reason ?? "Run a command"), command);
      if (!ok) return "The user refused to run this command. Do not run it another way.";
      const { code, output } = await powershell(command, ctx.signal, 120_000);
      return `Exit code: ${code}\n${truncate(output) || "(no output)"}`;
    },
  },
];
