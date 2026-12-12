// Agent orchestrator: hand a coding task to Claude Code or Codex, in one of the user's projects,
// and show what it does and what it changed.
//
// - The agent runs headless in the background: `claude -p` (stream-json) or `codex exec --json`.
//   The task goes through stdin, never the command line, so nothing in it can become an argument.
// - It may edit files but not run commands: Claude Code in acceptEdits mode (Bash is refused
//   without a prompt), Codex in its workspace-write sandbox. It never commits.
// - The diff is exact and leaves the user's git state alone: a snapshot of the working tree is
//   written as a git tree through a throwaway index before and after, and the two are compared.
//   The user's own index, stash and branches are never touched (git only gains a few objects).
// - Jobs and their diffs are kept in %APPDATA%/Hudly/agents.json (last 20).

import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { AgentFile, AgentJobInfo, AgentKind } from "../../shared/protocol.ts";
import { loadAgentPaths } from "./config.ts";
import { m } from "./messages.ts";
import { DATA_DIR } from "./paths.ts";

const FILE = join(DATA_DIR, "agents.json");
const KEEP_JOBS = 20;
const KEEP_STEPS = 60;
const MAX_DIFF = 300_000;
const MAX_MINUTES = 30;

export const AGENT_NAMES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex" };

interface Job extends AgentJobInfo {
  diff?: string;
}

const jobs: Job[] = load();
const running = new Map<string, ChildProcess>();
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function load(): Job[] {
  if (!existsSync(FILE)) return [];
  try {
    const list = JSON.parse(readFileSync(FILE, "utf8")) as Job[];
    // A job that was running when the core stopped cannot be followed any more.
    return list.map((j) =>
      j.state === "running" ? { ...j, state: "stopped" as const, endedAt: j.endedAt ?? j.startedAt } : j,
    );
  } catch {
    return [];
  }
}

function save(): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(jobs.slice(-KEEP_JOBS), null, 1));
}

export function onAgentsChange(fn: () => void): void {
  listeners.add(fn);
}

/** Steps can arrive many times a second: tell the UI at most every 300 ms. */
function changed(now = false): void {
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(
    () => {
      notifyTimer = null;
      for (const fn of listeners) fn();
    },
    now ? 0 : 300,
  );
}

/** Jobs for the UI, newest first, without their diffs (those are fetched one at a time). */
export function listAgentJobs(): AgentJobInfo[] {
  return [...jobs].reverse().map(({ diff: _diff, ...info }) => info);
}

export function agentDiff(id: string): string {
  return jobs.find((j) => j.id === id)?.diff ?? "";
}

export function clearAgentJobs(): void {
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].state !== "running") jobs.splice(i, 1);
  save();
  changed(true);
}

// --- finding the agents --------------------------------------------------------

let whereCache: { at: number; found: Record<AgentKind, string | null> } | null = null;

function where(name: string): string | null {
  try {
    const out = execFileSyncQuiet("where.exe", [name]);
    const lines = out.split(/\r?\n/).filter(Boolean);
    // Prefer a real program over a shell script with the same name.
    return lines.find((l) => /\.(exe|cmd)$/i.test(l)) ?? lines[0] ?? null;
  } catch {
    return null;
  }
}

function execFileSyncQuiet(file: string, args: string[]): string {
  return execFileSync(file, args, { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
}

/** The newest Claude Code that the Claude desktop app keeps for itself, if any. */
function desktopClaude(): string | null {
  const base = join(process.env.LOCALAPPDATA ?? "", "Claude-Data");
  if (!existsSync(base)) return null;
  const found: { path: string; at: number }[] = [];
  for (const app of safeList(base)) {
    const root = join(base, app, "claude-code");
    for (const version of safeList(root))
      for (const build of safeList(join(root, version))) {
        const exe = join(root, version, build, "claude.exe");
        if (existsSync(exe)) found.push({ path: exe, at: statSync(exe).mtimeMs });
      }
  }
  return found.sort((a, b) => b.at - a.at)[0]?.path ?? null;
}

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

function lookFor(agent: AgentKind): string | null {
  const home = process.env.USERPROFILE ?? "";
  const npm = join(process.env.APPDATA ?? "", "npm");
  const candidates =
    agent === "claude"
      ? [where("claude"), join(home, ".local", "bin", "claude.exe"), join(npm, "claude.cmd"), desktopClaude()]
      : [where("codex"), join(npm, "codex.cmd"), join(home, ".local", "bin", "codex.exe")];
  return candidates.find((c): c is string => Boolean(c && existsSync(c))) ?? null;
}

/** Where each agent is: the path set in Settings, else found on this PC (cached a minute). */
export function findAgents(): Record<AgentKind, string | null> {
  const set = loadAgentPaths();
  if (!whereCache || Date.now() - whereCache.at > 60_000)
    whereCache = { at: Date.now(), found: { claude: lookFor("claude"), codex: lookFor("codex") } };
  return {
    claude: set.claude && existsSync(set.claude) ? set.claude : whereCache.found.claude,
    codex: set.codex && existsSync(set.codex) ? set.codex : whereCache.found.codex,
  };
}

export function forgetAgentCache(): void {
  whereCache = null;
}

// --- git snapshots -------------------------------------------------------------

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      "git",
      args,
      { cwd, env: env ?? process.env, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)),
    ),
  );
}

/** The working tree as it is now (tracked and new files, .gitignore respected), as a git tree id. */
export async function snapshot(cwd: string): Promise<string> {
  const index = join(tmpdir(), `hudly-index-${randomUUID()}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    await git(cwd, ["read-tree", "HEAD"], env).catch(() => {}); // a repo with no commit yet
    await git(cwd, ["add", "-A"], env);
    return (await git(cwd, ["write-tree"], env)).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

export async function treeDiff(
  cwd: string,
  before: string,
  after: string,
): Promise<{ files: AgentFile[]; diff: string }> {
  const numstat = await git(cwd, ["diff", "--numstat", "-M", before, after]);
  const files = numstat
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...rest] = line.split("\t");
      return {
        path: rest.join("\t"),
        added: added === "-" ? -1 : Number(added),
        removed: removed === "-" ? -1 : Number(removed),
      };
    });
  let diff = files.length ? await git(cwd, ["diff", "-M", before, after]) : "";
  if (diff.length > MAX_DIFF) diff = `${diff.slice(0, MAX_DIFF)}\n${m().agentDiffCut}`;
  return { files, diff };
}

// --- reading what the agent does -------------------------------------------------

interface Parsed {
  step?: string;
  /** Latest thing the agent said; the last one is its answer. */
  text?: string;
  done?: { summary?: string; error?: string; cost?: number };
}

const short = (s: unknown, n = 90) => {
  const one = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const fileOf = (input: Record<string, unknown>) =>
  basename(String(input.file_path ?? input.path ?? input.notebook_path ?? ""));

/** One line of `claude -p --output-format stream-json --verbose`. */
export function parseClaude(line: string): Parsed[] {
  let ev: {
    type?: string;
    message?: { content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] };
    result?: string;
    is_error?: boolean;
    total_cost_usd?: number;
    subtype?: string;
  };
  try {
    ev = JSON.parse(line);
  } catch {
    return [];
  }
  if (ev.type === "assistant") {
    return (ev.message?.content ?? []).flatMap((c): Parsed[] => {
      if (c.type === "text" && c.text?.trim()) return [{ text: c.text }];
      if (c.type !== "tool_use") return [];
      const input = c.input ?? {};
      const t = m().agentSteps;
      switch (c.name) {
        case "Edit":
        case "MultiEdit":
        case "NotebookEdit":
          return [{ step: t.edit(fileOf(input)) }];
        case "Write":
          return [{ step: t.write(fileOf(input)) }];
        case "Read":
          return [{ step: t.read(fileOf(input)) }];
        case "Bash":
          return [{ step: t.run(short(input.command, 70)) }];
        case "Glob":
        case "Grep":
          return [{ step: t.search(short(input.pattern, 60)) }];
        case "TodoWrite":
          return [{ step: t.plan }];
        case "WebSearch":
        case "WebFetch":
          return [{ step: t.web(short(input.query ?? input.url, 60)) }];
        default:
          return [{ step: short(c.name, 40) }];
      }
    });
  }
  if (ev.type === "result") {
    const failed = ev.is_error || (ev.subtype && ev.subtype !== "success");
    return [
      {
        done: {
          summary: failed ? undefined : ev.result,
          error: failed ? short(ev.result || ev.subtype, 400) : undefined,
          cost: ev.total_cost_usd,
        },
      },
    ];
  }
  return [];
}

/** One line of `codex exec --json` (the current item events, and the older {msg} ones). */
export function parseCodex(line: string): Parsed[] {
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(line);
  } catch {
    return [];
  }
  const t = m().agentSteps;
  const item = ev.item as Record<string, unknown> | undefined;
  if (ev.type === "item.started" && item?.type === "command_execution")
    return [{ step: t.run(short(item.command, 70)) }];
  if (ev.type === "item.completed" && item) {
    if (item.type === "agent_message") return [{ text: String(item.text ?? "") }];
    if (item.type === "file_change") {
      const changes = (item.changes as { path?: string }[] | undefined) ?? [];
      return [{ step: t.edit(changes.map((c) => basename(c.path ?? "")).join(", ")) }];
    }
    if (item.type === "mcp_tool_call") return [{ step: short(`${item.server ?? ""}.${item.tool ?? ""}`, 60) }];
    if (item.type === "web_search") return [{ step: t.web(short(item.query, 60)) }];
    if (item.type === "todo_list") return [{ step: t.plan }];
    return [];
  }
  if (ev.type === "turn.completed") return [{ done: {} }];
  if (ev.type === "turn.failed") return [{ done: { error: short((ev.error as { message?: string })?.message, 400) } }];
  if (ev.type === "error") return [{ done: { error: short(ev.message, 400) } }];
  // Older codex: {"msg": {"type": ...}}
  const msg = ev.msg as Record<string, unknown> | undefined;
  if (!msg) return [];
  if (msg.type === "agent_message") return [{ text: String(msg.message ?? "") }];
  if (msg.type === "exec_command_begin") return [{ step: t.run(short([msg.command].flat().join(" "), 70)) }];
  if (msg.type === "patch_apply_begin")
    return [
      {
        step: t.edit(
          Object.keys((msg.changes as object) ?? {})
            .map((p) => basename(p))
            .join(", "),
        ),
      },
    ];
  if (msg.type === "task_complete") return [{ done: { summary: (msg.last_agent_message as string) || undefined } }];
  if (msg.type === "error") return [{ done: { error: short(msg.message, 400) } }];
  return [];
}

// --- running a job ---------------------------------------------------------------

function argsFor(agent: AgentKind): string[] {
  return agent === "claude"
    ? ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"]
    : ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-"];
}

/** The agent gets the user's environment minus Hudly's own secrets. */
function agentEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("HUDLY_")) delete env[k];
  return env;
}

export interface StartJob {
  agent: AgentKind;
  /** Project id and the folder of the checkout, both from the project registry. */
  project: string;
  path: string;
  task: string;
  /** Tests point this at a fake agent. */
  command?: string;
  args?: string[];
}

export async function startAgentJob(req: StartJob): Promise<Job> {
  const exe = req.command ?? findAgents()[req.agent];
  if (!exe) throw new Error(m().agentNotFound(AGENT_NAMES[req.agent]));
  if (!existsSync(join(req.path, ".git"))) throw new Error(m().agentNotGit(req.project));
  const busy = jobs.find((j) => j.state === "running" && j.path === req.path);
  if (busy) throw new Error(m().agentBusy(req.project, AGENT_NAMES[busy.agent]));

  const before = await snapshot(req.path);
  const job: Job = {
    id: randomUUID().slice(0, 8),
    agent: req.agent,
    project: req.project,
    path: req.path,
    task: req.task,
    state: "running",
    startedAt: new Date().toISOString(),
    steps: [],
    files: [],
  };
  jobs.push(job);
  if (jobs.length > KEEP_JOBS) jobs.splice(0, jobs.length - KEEP_JOBS);

  const args = req.args ?? argsFor(req.agent);
  // npm installs agents as .cmd scripts, which only cmd.exe can start. The arguments are fixed
  // flags (never user text: the task goes through stdin), so nothing in them needs escaping.
  const viaCmd = /\.(cmd|bat)$/i.test(exe);
  const child = spawn(
    viaCmd ? (process.env.ComSpec ?? "cmd.exe") : exe,
    viaCmd ? ["/d", "/s", "/c", `""${exe}" ${args.join(" ")}"`] : args,
    {
      cwd: req.path,
      env: agentEnv(),
      windowsHide: true,
      windowsVerbatimArguments: viaCmd,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  running.set(job.id, child);
  child.stdin.end(req.task);

  const parse = req.agent === "claude" ? parseClaude : parseCodex;
  let lastText = "";
  let result: Parsed["done"] | undefined;
  let stderr = "";
  const step = (text: string) => {
    job.steps.push({ at: new Date().toISOString(), text });
    if (job.steps.length > KEEP_STEPS) job.steps.splice(0, job.steps.length - KEEP_STEPS);
    changed();
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    for (const p of parse(line)) {
      if (p.step) step(p.step);
      if (p.text) lastText = p.text;
      if (p.done) result = { ...result, ...p.done };
    }
  });
  child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
  const timer = setTimeout(() => stopAgentJob(job.id, m().agentTooLong(MAX_MINUTES)), MAX_MINUTES * 60_000);

  child.on("error", (err) => step(`${m().agentFailed}: ${err.message}`));
  child.on("close", (code) => {
    clearTimeout(timer);
    running.delete(job.id);
    void finish(job, before, code, result, lastText, stderr);
  });
  save();
  changed(true);
  return job;
}

async function finish(
  job: Job,
  before: string,
  code: number | null,
  result: Parsed["done"] | undefined,
  lastText: string,
  stderr: string,
): Promise<void> {
  try {
    const after = await snapshot(job.path);
    Object.assign(job, await treeDiff(job.path, before, after));
  } catch (err) {
    job.steps.push({ at: new Date().toISOString(), text: `git: ${err instanceof Error ? err.message : String(err)}` });
  }
  job.endedAt = new Date().toISOString();
  job.cost = result?.cost;
  if (job.state === "running") {
    const error =
      result?.error ??
      (code !== 0 ? stderr.trim().split(/\r?\n/).slice(-3).join(" ") || m().agentExit(code ?? "?") : undefined);
    job.state = error ? "failed" : "done";
    job.error = error;
  }
  const summary = result?.summary || lastText || undefined;
  // A failed run often repeats its error as its last words: show it once.
  job.summary = summary && summary.trim() !== job.error ? summary : undefined;
  save();
  changed(true);
}

/** Stops a running job and its whole process tree. */
export function stopAgentJob(id: string, reason?: string): boolean {
  const child = running.get(id);
  const job = jobs.find((j) => j.id === id);
  if (!child || !job) return false;
  job.state = reason ? "failed" : "stopped";
  if (reason) job.error = reason;
  if (process.platform === "win32" && child.pid)
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  else child.kill();
  changed(true);
  return true;
}

export function stopAllAgents(): void {
  for (const id of running.keys()) stopAgentJob(id);
}

/** For tests: wait until a job is no longer running. */
export async function waitForJob(id: string, timeoutMs = 30_000): Promise<AgentJobInfo | undefined> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const job = jobs.find((j) => j.id === id);
    if (job && job.state !== "running" && job.endedAt) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  return jobs.find((j) => j.id === id);
}
