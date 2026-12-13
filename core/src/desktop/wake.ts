// Wake word: runs wake.ps1 (Windows speech recognition, offline) while the user has it on, and
// reports what it hears. The mic audio never leaves this PC: only "the phrase was heard" does.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { WakeInfo } from "../../../shared/protocol.ts";

const SCRIPT = join(import.meta.dirname, "wake.ps1");
/** Below this the recognizer was guessing (measured: the phrase itself scores 0.9+). */
const MIN_CONFIDENCE = 0.6;
/** The same phrase is often reported twice in a row. */
const DEBOUNCE_MS = 2000;

type Event = { type: "heard" } | { type: "state"; info: WakeInfo };

let child: ChildProcessWithoutNullStreams | null = null;
let phrase = "";
let info: WakeInfo = { enabled: false, state: "off", phrase: "" };
let lastHeard = 0;
let crashes: number[] = [];
const listeners: ((e: Event) => void)[] = [];

export function onWake(fn: (e: Event) => void): void {
  listeners.push(fn);
}

const emit = (e: Event) => listeners.forEach((fn) => fn(e));

function setInfo(next: Partial<WakeInfo>): void {
  info = { ...info, ...next };
  emit({ type: "state", info });
}

export const wakeInfo = (): WakeInfo => info;

/** "Hey Hudly", "OK Hudly", "Hi Hudly" for the assistant's name. */
export function wakePhrases(name: string): string[] {
  const n =
    name
      .trim()
      .replace(/[|\r\n]/g, " ")
      .toLowerCase() || "hudly";
  return [`hey ${n}`, `ok ${n}`, `hi ${n}`];
}

function start(name: string): void {
  phrase = name;
  const phrases = wakePhrases(name);
  setInfo({ state: "starting", phrase: `Hey ${name.trim() || "Hudly"}`, message: undefined });
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], {
    windowsHide: true,
    env: { ...process.env, HUDLY_WAKE_PHRASES: phrases.join("|"), HUDLY_WAKE_MIN: String(MIN_CONFIDENCE) },
  });
  child = ps;
  let error = "";
  createInterface({ input: ps.stdout }).on("line", (line) => {
    if (line.startsWith("READY")) setInfo({ state: "listening" });
    else if (line.startsWith("ERROR ")) error = line.slice(6);
    else if (line.startsWith("WAKE ") && Date.now() - lastHeard > DEBOUNCE_MS) {
      lastHeard = Date.now();
      emit({ type: "heard" });
    }
  });
  ps.stderr.on("data", (d) => (error ||= String(d).trim().split("\n")[0]));
  ps.on("exit", () => {
    if (child !== ps) return; // stopped on purpose
    child = null;
    // Crashed: try again, but not forever (no mic, recognizer missing...).
    crashes = [...crashes.filter((t) => Date.now() - t < 60_000), Date.now()];
    if (crashes.length <= 3 && !error) setTimeout(() => info.enabled && !child && start(phrase), 2000);
    else setInfo({ state: "error", message: error || "The wake word listener stopped." });
  });
}

function stop(): void {
  const ps = child;
  child = null;
  if (ps) {
    ps.stdin.end();
    ps.kill();
  }
}

/** Turns the listener on or off, and restarts it when the assistant's name changed. */
export function applyWake(enabled: boolean, name: string): void {
  if (process.platform !== "win32") enabled = false;
  if (!enabled) {
    stop();
    crashes = [];
    if (info.enabled || info.state !== "off") setInfo({ enabled: false, state: "off", message: undefined });
    return;
  }
  info = { ...info, enabled: true };
  if (child && phrase === name) return;
  stop();
  crashes = [];
  start(name);
}
