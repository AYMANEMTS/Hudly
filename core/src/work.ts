// What the user did on their code, read from what is already on this PC:
//   - git: their own commits in every known project, the branch, and changes not committed yet
//   - Claude Code (~/.claude/projects/*/*.jsonl) and Codex (~/.codex/sessions/**/*.jsonl.zst):
//     what they asked these coding agents, per session and project. Opt-in (Settings → Work),
//     because those sessions can hold client code and secrets.
// Everything stays local: it is only read when the assistant calls a work tool, and only a short summary
// goes to the model.

import { execFile } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { zstdDecompress } from "node:zlib";
import { promisify } from "node:util";
import { type Checkout, type LocalProject, projectsOnThisPC } from "./projects.ts";

const run = promisify(execFile);
const unzstd = promisify(zstdDecompress);

export type Period = "today" | "yesterday" | "last_7_days" | "last_30_days";

export interface Range {
  from: Date;
  to: Date;
}

/** Local-time day boundaries, so "today" means the user's today. */
export function rangeOf(period: Period, now = new Date()): Range {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysAgo = (n: number) => new Date(midnight.getTime() - n * 86_400_000);
  switch (period) {
    case "yesterday":
      return { from: daysAgo(1), to: midnight };
    case "last_7_days":
      return { from: daysAgo(6), to: now };
    case "last_30_days":
      return { from: daysAgo(29), to: now };
    default:
      return { from: midnight, to: now };
  }
}

const inRange = (t: number, r: Range) => t >= r.from.getTime() && t < r.to.getTime();
const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
};
const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5);
const day = (t: number) =>
  new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

// ── git ──────────────────────────────────────────────────────────────────────

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run("git", args, { cwd, windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    // Only the end: `git status --porcelain` lines start with a meaningful space.
    return stdout.trimEnd();
  } catch {
    return "";
  }
}

export interface Commit {
  hash: string;
  time: number;
  author: string;
  subject: string;
  branch: string;
}

export interface RepoActivity {
  project: string;
  env: string | null;
  path: string;
  branch: string;
  /** The user's own commits in the range (all branches). */
  commits: Commit[];
  /** `git status --porcelain` lines: work not committed yet. */
  uncommitted: string[];
  /** Some of those files changed inside the range (old leftovers are not "today's work"). */
  touched: boolean;
}

const SEP = "\u001f";

/** The user's commits (by this repo's git user.email / user.name) plus the working tree state. */
async function repoActivity(project: LocalProject, c: Checkout, range: Range, everyone = false): Promise<RepoActivity> {
  const [branch, email, name, status] = await Promise.all([
    git(c.path, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(c.path, ["config", "user.email"]),
    git(c.path, ["config", "user.name"]),
    git(c.path, ["status", "--porcelain"]),
  ]);
  const log = await git(c.path, [
    "log",
    "--all",
    "--no-merges",
    `--since=${range.from.toISOString()}`,
    `--until=${range.to.toISOString()}`,
    `--format=%h${SEP}%at${SEP}%an${SEP}%ae${SEP}%s${SEP}%S`,
    "--source",
    "-n",
    "200",
  ]);
  const uncommitted = status ? status.split("\n") : [];
  const seen = new Set<string>();
  const commits: Commit[] = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const [hash, at, an, ae, subject, source] = line.split(SEP);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const mine = (email && ae.toLowerCase() === email.toLowerCase()) || (name && an === name);
    if (!everyone && (email || name) && !mine) continue;
    commits.push({
      hash,
      time: Number(at) * 1000,
      author: an,
      subject,
      branch: (source ?? "").replace(/^refs\/(heads|remotes)\//, ""),
    });
  }
  return {
    project: project.id,
    env: c.env,
    path: c.path,
    branch: branch.trim() || "?",
    commits,
    uncommitted,
    touched: await changedSince(c.path, uncommitted, range.from.getTime()),
  };
}

/** True when one of the changed files (first 40) was modified after `since`. */
async function changedSince(root: string, porcelain: string[], since: number): Promise<boolean> {
  for (const line of porcelain.slice(0, 40)) {
    const file = line.slice(3).replace(/^"|"$/g, "").split(" -> ").pop() ?? "";
    const mtime = await stat(join(root, file))
      .then((x) => x.mtimeMs)
      .catch(() => 0);
    if (mtime >= since) return true;
  }
  return false;
}

/** Runs a few at a time so 30 repos don't start 120 git processes at once. */
async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export async function gitActivity(range: Range, projects = projectsOnThisPC()): Promise<RepoActivity[]> {
  const copies = projects.flatMap((p) => p.checkouts.map((c) => ({ p, c })));
  return pool(copies, 6, ({ p, c }) => repoActivity(p, c, range));
}

// ── Claude Code / Codex sessions ─────────────────────────────────────────────

export interface AgentSession {
  tool: "Claude Code" | "Codex";
  id: string;
  cwd: string;
  title: string;
  start: number;
  end: number;
  /** What the user asked, in order (within the range). */
  prompts: string[];
  /** Codex keeps the agent's last answer of each turn; the final one says where it ended. */
  lastAnswer?: string;
}

const MAX_PROMPT = 220;

/** Text the user typed, without the wrappers the tools add (environment, reminders, tool results). */
function userText(content: unknown): string {
  const parts =
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : ""))
        : [];
  const text = parts.join(" ").trim();
  if (!text || /^(<|\[Image|\[Request interrupted|Caveat:|This session is being continued)/.test(text)) return "";
  return text;
}

const claudeDir = () => join(homedir(), ".claude", "projects");
const codexDir = () => join(homedir(), ".codex");

async function claudeSession(file: string, range: Range): Promise<AgentSession | null> {
  const s: AgentSession = { tool: "Claude Code", id: "", cwd: "", title: "", start: 0, end: 0, prompts: [] };
  const lines = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    // Sessions are tens of MB: only parse the few kinds of lines we use.
    const isUser = line.includes('"type":"user"');
    const isTitle = line.includes('"type":"custom-title"');
    if (!isUser && !isTitle) continue;
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.type === "custom-title" && typeof j.customTitle === "string") s.title = j.customTitle;
    if (j.type !== "user" || j.isMeta || j.isSidechain) continue;
    const t = Date.parse(String(j.timestamp));
    if (!inRange(t, range)) continue;
    const text = userText((j.message as { content?: unknown } | undefined)?.content);
    if (!text) continue;
    s.id ||= String(j.sessionId ?? "");
    s.cwd ||= String(j.cwd ?? "");
    s.start ||= t;
    s.end = t;
    s.prompts.push(clip(text, MAX_PROMPT));
  }
  return s.prompts.length ? s : null;
}

async function claudeSessions(range: Range): Promise<AgentSession[]> {
  const root = claudeDir();
  if (!existsSync(root)) return [];
  const files: string[] = [];
  for (const dir of await readdir(root)) {
    const entries = await readdir(join(root, dir)).catch(() => []);
    for (const f of entries) if (f.endsWith(".jsonl")) files.push(join(root, dir, f));
  }
  // A session written to before the range started has nothing new in it.
  const recent = (
    await Promise.all(files.map(async (f) => ((await stat(f)).mtimeMs >= range.from.getTime() ? f : null)))
  ).filter((f): f is string => !!f);
  return (await pool(recent, 4, (f) => claudeSession(f, range))).filter((s): s is AgentSession => !!s);
}

async function codexTitles(): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const text = await readFile(join(codexDir(), "session_index.jsonl"), "utf8").catch(() => "");
  for (const line of text.split("\n").filter(Boolean)) {
    try {
      const j = JSON.parse(line) as { id: string; thread_name?: string };
      if (j.thread_name) titles.set(j.id, j.thread_name);
    } catch {
      /* skip */
    }
  }
  return titles;
}

async function codexSession(file: string, range: Range, titles: Map<string, string>): Promise<AgentSession | null> {
  const raw = await readFile(file);
  const text = file.endsWith(".zst") ? (await unzstd(raw)).toString("utf8") : raw.toString("utf8");
  const s: AgentSession = { tool: "Codex", id: "", cwd: "", title: "", start: 0, end: 0, prompts: [] };
  for (const line of text.split("\n")) {
    if (!line) continue;
    let j: { type?: string; timestamp?: string; payload?: Record<string, unknown> };
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const p = j.payload ?? {};
    if (j.type === "session_meta") {
      s.id = String(p.id ?? "");
      s.cwd = String(p.cwd ?? "");
      s.title = titles.get(s.id) ?? "";
      continue;
    }
    const t = Date.parse(String(j.timestamp));
    if (!inRange(t, range)) continue;
    if (j.type === "response_item" && p.type === "message" && p.role === "user") {
      const said = userText(p.content);
      if (!said || said.startsWith("# Files pasted")) continue;
      s.start ||= t;
      s.end = t;
      s.prompts.push(clip(said, MAX_PROMPT));
    } else if (j.type === "event_msg" && p.type === "task_complete" && typeof p.last_agent_message === "string") {
      s.lastAnswer = clip(p.last_agent_message, 300);
    }
  }
  return s.prompts.length ? s : null;
}

async function codexSessions(range: Range): Promise<AgentSession[]> {
  const root = join(codexDir(), "sessions");
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { recursive: true });
  const files = entries.filter((f) => /\.jsonl(\.zst)?$/.test(f)).map((f) => join(root, f));
  const recent = (
    await Promise.all(files.map(async (f) => ((await stat(f)).mtimeMs >= range.from.getTime() ? f : null)))
  ).filter((f): f is string => !!f);
  const titles = await codexTitles();
  return (await pool(recent, 4, (f) => codexSession(f, range, titles).catch(() => null))).filter(
    (s): s is AgentSession => !!s,
  );
}

export async function agentSessions(range: Range): Promise<AgentSession[]> {
  const [claude, codex] = await Promise.all([
    claudeSessions(range).catch(() => []),
    codexSessions(range).catch(() => []),
  ]);
  return [...claude, ...codex].sort((a, b) => a.start - b.start);
}

// ── matching and the report the model reads ─────────────────────────────────

const normPath = (p: string) =>
  resolve(p)
    .toLowerCase()
    .replace(/[\\/]+$/, "");

/** The project a folder belongs to (the deepest checkout that contains it). */
function projectOfPath(path: string, projects: LocalProject[]): string | null {
  if (!path) return null;
  const p = normPath(path);
  let best: { id: string; len: number } | null = null;
  for (const proj of projects) {
    for (const c of proj.checkouts) {
      const root = normPath(c.path);
      if ((p === root || p.startsWith(root + "\\")) && (!best || root.length > best.len))
        best = { id: proj.id, len: root.length };
    }
  }
  return best?.id ?? null;
}

const MAX_COMMITS = 15;
const MAX_PROMPTS = 6;

/** A plain-text report grouped by project, short enough for the model's context. */
export async function workReport(
  period: Period,
  opts: { projects?: LocalProject[]; agents: boolean },
): Promise<string> {
  const range = rangeOf(period);
  const projects = opts.projects ?? projectsOnThisPC();
  const scoped = !!opts.projects; // one project asked for: skip sessions of other folders
  const [repos, sessions] = await Promise.all([
    gitActivity(range, projects),
    opts.agents ? agentSessions(range) : Promise.resolve([]),
  ]);

  const byProject = new Map<string, { repos: RepoActivity[]; sessions: AgentSession[] }>();
  const slot = (id: string) => byProject.get(id) ?? byProject.set(id, { repos: [], sessions: [] }).get(id)!;
  for (const r of repos) if (r.commits.length || r.touched) slot(r.project).repos.push(r);
  const other: AgentSession[] = [];
  for (const s of sessions) {
    const id = projectOfPath(s.cwd, projects);
    if (id) slot(id).sessions.push(s);
    else if (!scoped) other.push(s);
  }

  const multiDay = period === "last_7_days" || period === "last_30_days";
  const when = (t: number) => (multiDay ? `${day(t)} ${hhmm(t)}` : hhmm(t));
  const out: string[] = [
    `Work activity, ${period.replace(/_/g, " ")} (${range.from.toLocaleString("en-GB")} → ${range.to.toLocaleString("en-GB")}).`,
  ];

  for (const [id, { repos: rs, sessions: ss }] of byProject) {
    out.push("", `## ${id}`);
    for (const r of rs) {
      out.push(`${r.env ? `[${r.env}] ` : ""}${r.path} — on branch ${r.branch}`);
      if (r.commits.length) {
        out.push(`  Commits by the user (${r.commits.length}):`);
        for (const c of r.commits.slice(0, MAX_COMMITS))
          out.push(`  - ${when(c.time)} ${c.subject}${c.branch && c.branch !== r.branch ? ` (${c.branch})` : ""}`);
        if (r.commits.length > MAX_COMMITS) out.push(`  - … ${r.commits.length - MAX_COMMITS} more`);
      }
      if (r.touched) {
        out.push(
          `  Not committed yet (${r.uncommitted.length} files): ${r.uncommitted
            .slice(0, 8)
            .map((l) => l.slice(3))
            .join(", ")}${r.uncommitted.length > 8 ? ", …" : ""}`,
        );
      }
    }
    for (const s of ss) out.push(...sessionLines(s, when));
  }
  if (other.length) {
    out.push("", "## Agent sessions outside the known projects");
    for (const s of other) out.push(...sessionLines(s, when, true));
  }
  if (byProject.size === 0 && other.length === 0)
    out.push(
      "",
      "No commits, uncommitted changes" + (opts.agents ? " or Claude Code / Codex sessions" : "") + " in this period.",
    );
  if (!opts.agents) out.push("", "(Claude Code / Codex history is off: the user can turn it on in Settings → Work.)");
  return out.join("\n");
}

function sessionLines(s: AgentSession, when: (t: number) => string, showCwd = false): string[] {
  const head = `${s.tool} session${s.title ? ` "${s.title}"` : ""}, ${when(s.start)}–${hhmm(s.end)}${showCwd ? ` in ${s.cwd}` : ""}, ${s.prompts.length} request(s):`;
  const picks = s.prompts.length > MAX_PROMPTS ? [...s.prompts.slice(0, 3), "…", ...s.prompts.slice(-3)] : s.prompts;
  return [head, ...picks.map((p) => `  > ${p}`), ...(s.lastAnswer ? [`  Last answer: ${s.lastAnswer}`] : [])];
}

/** One project in depth: its guide files, recent commits from everyone, and the state of each copy. */
export async function projectBrief(project: LocalProject, agents: boolean): Promise<string> {
  const out: string[] = [`# ${project.id} (${project.stack}${project.notes ? `; ${project.notes}` : ""})`];
  const range = rangeOf("last_30_days");
  for (const c of project.checkouts) {
    const r = await repoActivity(project, c, range, true);
    out.push("", `${c.env ? `[${c.env}] ` : ""}${c.path} — on branch ${r.branch}`);
    const last = r.commits.slice(0, 10);
    out.push(last.length ? "Recent commits (everyone, last 30 days):" : "No commits in the last 30 days.");
    for (const k of last) out.push(`- ${day(k.time)} ${k.author}: ${k.subject}`);
    if (r.uncommitted.length)
      out.push(
        `Not committed yet (${r.uncommitted.length} files): ${r.uncommitted
          .slice(0, 10)
          .map((l) => l.slice(3))
          .join(", ")}`,
      );
  }
  // The project's own guide for coding agents says what it is and how it works.
  const first = project.checkouts[0]?.path;
  for (const name of ["AGENTS.md", "CLAUDE.md", "README.md"]) {
    const text = first ? await readFile(join(first, name), "utf8").catch(() => "") : "";
    if (!text.trim() || (name === "CLAUDE.md" && text.trim().startsWith("@AGENTS.md"))) continue;
    out.push("", `--- ${name} (start) ---`, text.slice(0, 3500), text.length > 3500 ? "… (cut)" : "");
    if (name !== "README.md") break; // AGENTS.md / CLAUDE.md is enough; README only as a last resort
  }
  if (agents) {
    const sessions = (await agentSessions(rangeOf("last_7_days"))).filter((s) => projectOfPath(s.cwd, [project]));
    const recent = sessions.slice(-3);
    if (recent.length) {
      out.push("", "Latest Claude Code / Codex sessions here (last 7 days):");
      for (const s of recent) out.push(...sessionLines(s, (t) => `${day(t)} ${hhmm(t)}`));
    }
  }
  return out.join("\n");
}
