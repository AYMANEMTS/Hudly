// Talks to desktop.ps1: one PowerShell process kept alive for all desktop actions, so the UI
// Automation setup (~1-2 s) happens once and element numbers survive between tool calls.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "desktop.ps1");

let child: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let seq = 0;
const pending = new Map<
  string,
  { done: (out: string) => void; fail: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
>();

function reset(reason: string): void {
  child?.kill();
  child = null;
  buffer = "";
  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.fail(new Error(reason));
  }
  pending.clear();
}

function worker(): ChildProcessWithoutNullStreams {
  if (child) return child;
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], {
    windowsHide: true,
  });
  ps.stdout.setEncoding("utf8");
  ps.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      const sp = line.indexOf(" ");
      const p = pending.get(line.slice(0, sp));
      if (!p) continue;
      pending.delete(line.slice(0, sp));
      clearTimeout(p.timer);
      p.done(Buffer.from(line.slice(sp + 1), "base64").toString("utf8"));
    }
  });
  let errors = "";
  ps.stderr.on("data", (d) => (errors = (errors + String(d)).slice(-2000)));
  ps.on("exit", () => {
    if (child === ps) reset(`The desktop helper stopped. ${errors.trim()}`.trim());
  });
  child = ps;
  return ps;
}

/** Runs PowerShell code inside the helper (where desktop.ps1's functions exist) and returns its output. */
export function desktop(code: string, timeoutMs = 30_000): Promise<string> {
  const id = String(++seq);
  const ps = worker();
  return new Promise((done, fail) => {
    // A hung call (e.g. an app showing a modal dialog) blocks the helper: restart it.
    const timer = setTimeout(
      () => reset("The desktop action timed out (the app may be busy or showing a dialog)."),
      timeoutMs,
    );
    pending.set(id, { done, fail, timer });
    ps.stdin.write(`${id} ${Buffer.from(code, "utf8").toString("base64")}\n`);
  });
}

/** A PowerShell string literal. */
export const ps = (s: unknown) => `'${String(s ?? "").replace(/'/g, "''")}'`;

process.on("exit", () => child?.kill());
