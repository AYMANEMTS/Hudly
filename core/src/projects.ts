// Project registry, split in two so it works on several PCs:
//   projects.json        (shared, in git)   what each project is: name, repo, aliases, stack, notes
//   profile.local.json   (this PC only)     where to look (projectRoots) and where each project is (checkouts)
// A project is recognised on any PC by its git remote, so a fresh scan on the work PC
// finds the same projects at their own paths.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DATA_DIR } from "./paths.ts";

export interface Project {
  name: string;
  /** Normalised git remote, e.g. github.com/acme/shop-api. Null for local-only repos. */
  repo: string | null;
  aliases: string[];
  stack: string;
  /** backend / web / mobile / desktop, guessed from the stack; helps match "shop backend". */
  kind?: string;
  notes: string;
  /** Hidden from the assistant (SDKs, third-party clones...). */
  ignore?: boolean;
}

export interface Checkout {
  path: string;
  /** "prod" / "dev" when the path says so. */
  env: string | null;
}

interface LocalProfile {
  profile?: string;
  projectRoots?: string[];
  checkouts?: Record<string, Checkout[]>;
  lastScan?: string;
}

const PROJECTS_FILE = join(DATA_DIR, "projects.json");
const PROFILE_FILE = join(DATA_DIR, "profile.local.json");

/** Where to look when profile.local.json sets no projectRoots. */
const DEFAULT_ROOTS = ["~/DEV", "~/Documents", "~/Desktop", "~/source/repos", "~/projects"];
const SKIP_DIRS = new Set(["node_modules", "vendor", "build", "dist", "target", "AppData", "Library", "$Recycle.Bin"]);
const MAX_DEPTH = 4;

const readJson = <T>(file: string, fallback: T): T =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;

export function loadProjects(): Record<string, Project> {
  return readJson<{ projects: Record<string, Project> }>(PROJECTS_FILE, { projects: {} }).projects;
}

function loadLocal(): LocalProfile {
  return readJson<LocalProfile>(PROFILE_FILE, {});
}

const expand = (p: string) => resolve(p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

/** github.com/owner/repo from https://..., git@github.com:..., with or without .git and credentials. */
export function normalizeRemote(url: string): string {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/:(?!\d)/, "/")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

async function readRemote(repoDir: string): Promise<string | null> {
  try {
    const config = await readFile(join(repoDir, ".git", "config"), "utf8");
    const origin = config.match(/\[remote "origin"\][^[]*?url\s*=\s*(.+)/);
    return origin ? normalizeRemote(origin[1]) : null;
  } catch {
    return null; // worktrees / submodules keep .git as a file; treat as local
  }
}

async function detectStack(dir: string): Promise<string> {
  const has = (f: string) => existsSync(join(dir, f));
  const parts: string[] = [];
  if (has("pubspec.yaml")) parts.push("Flutter");
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>;
      const known: [string, string][] = [
        ["next", "Next.js"],
        ["@nestjs/core", "NestJS"],
        ["expo", "Expo"],
        ["react-native", "React Native"],
        ["@tauri-apps/api", "Tauri"],
        ["nuxt", "Nuxt"],
        ["vue", "Vue"],
        ["react", "React"],
        ["express", "Express"],
        ["fastify", "Fastify"],
      ];
      const found = known.filter(([dep]) => deps[dep]).map(([, label]) => label);
      parts.push(...(found.length ? found : ["Node.js"]));
      if (deps.typescript) parts.push("TypeScript");
    } catch {
      parts.push("Node.js");
    }
  }
  if (has("composer.json")) {
    const composer = readFileSync(join(dir, "composer.json"), "utf8");
    // A PHP app's package.json is only for its asset build: drop the "Node.js" guess.
    if (parts.at(-1) === "Node.js") parts.pop();
    parts.push(composer.includes("laravel/framework") ? "Laravel (PHP)" : "PHP");
  }
  if (has("go.mod")) parts.push("Go");
  if (has("Cargo.toml")) parts.push("Rust");
  if (has("pyproject.toml") || has("requirements.txt")) parts.push("Python");
  if (has("pom.xml") || has("build.gradle")) parts.push("Java/Kotlin");
  return [...new Set(parts)].join(", ") || "unknown";
}

function guessKind(stack: string): string | undefined {
  if (/Flutter|Expo|React Native/.test(stack)) return "mobile";
  if (/Tauri/.test(stack)) return "desktop";
  if (/Laravel|PHP|NestJS|Express|Fastify|Go|Python|Java/.test(stack)) return "backend";
  if (/Next\.js|React|Vue|Nuxt/.test(stack)) return "web";
  return undefined;
}

/** Words people use for each kind, in English, French and Darija-ish shorthand. */
const KIND_WORDS: Record<string, string[]> = {
  backend: ["backend", "back", "server", "serveur", "api"],
  web: ["front", "frontend", "web", "dashboard", "site", "admin"],
  mobile: ["mobile", "app", "application", "flutter"],
  desktop: ["desktop", "app"],
};

function guessEnv(path: string): string | null {
  if (/(^|[\\/\s_-])prod(uction)?([\\/\s_-]|$)/i.test(path)) return "prod";
  if (/(^|[\\/\s_-])(dev|develop|staging)([\\/\s_-]|$)/i.test(path)) return "dev";
  return null;
}

/** Folders that contain a .git, up to MAX_DEPTH below each root. */
async function findRepos(root: string, depth = 0, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  if (entries.some((e) => e.name === ".git")) {
    out.push(root);
    return out; // don't look for repos inside a repo
  }
  if (depth >= MAX_DEPTH) return out;
  for (const e of entries) {
    if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) {
      await findRepos(join(root, e.name), depth + 1, out);
    }
  }
  return out;
}

/** Folder name, repo name, and the grouping folder it sits in ("ACME PROD" → "acme prod"). */
function autoAliases(folder: string, repo: string | null, group: string | null): string[] {
  const words = (s: string) => s.toLowerCase().replace(/[-_]+/g, " ").trim();
  const names = [folder, repo ? basename(repo) : "", group ?? ""].filter(Boolean).map(words);
  return [...new Set(names)];
}

/** Scans this PC's project roots, adds new projects to projects.json and saves this PC's paths. */
export async function scanProjects(): Promise<{ found: number; added: string[] }> {
  const local = loadLocal();
  const roots = (local.projectRoots?.length ? local.projectRoots : DEFAULT_ROOTS)
    .map(expand)
    .filter((r) => existsSync(r));
  const file = readJson<{ projects: Record<string, Project> }>(PROJECTS_FILE, { projects: {} });
  const projects = file.projects;
  const byRepo = new Map(
    Object.entries(projects)
      .filter(([, p]) => p.repo)
      .map(([id, p]) => [p.repo!, id]),
  );
  const checkouts: Record<string, Checkout[]> = {};
  const added: string[] = [];

  const repoDirs = [...new Set((await Promise.all(roots.map((r) => findRepos(r)))).flat())];
  for (const dir of repoDirs) {
    const repo = await readRemote(dir);
    const folder = basename(dir);
    let id = repo
      ? byRepo.get(repo)
      : Object.keys(projects).find((k) => !projects[k].repo && k === folder.toLowerCase());
    if (!id) {
      id = (repo ? basename(repo) : folder).toLowerCase();
      if (projects[id] && projects[id].repo !== repo) id = repo ? repo.split("/").slice(-2).join("-") : `${id}-local`;
      const stack = await detectStack(dir);
      const parent = dirname(dir);
      const group = roots.includes(parent) ? null : basename(parent);
      projects[id] = {
        name: folder,
        repo,
        aliases: autoAliases(folder, repo, group),
        stack,
        kind: guessKind(stack),
        notes: "",
      };
      if (repo) byRepo.set(repo, id);
      added.push(id);
    }
    (checkouts[id] ??= []).push({ path: dir, env: guessEnv(dir) });
  }

  mkdirSync(DATA_DIR, { recursive: true }); // first run
  if (added.length) writeFileSync(PROJECTS_FILE, JSON.stringify({ projects }, null, 2) + "\n");
  writeFileSync(
    PROFILE_FILE,
    JSON.stringify({ ...local, checkouts, lastScan: new Date().toISOString() }, null, 2) + "\n",
  );
  return { found: repoDirs.length, added };
}

export interface LocalProject extends Project {
  id: string;
  checkouts: Checkout[];
}

/** Projects that exist on this PC (not ignored), with their paths here. */
export function projectsOnThisPC(): LocalProject[] {
  const projects = loadProjects();
  const checkouts = loadLocal().checkouts ?? {};
  return Object.entries(projects)
    .filter(([id, p]) => !p.ignore && checkouts[id]?.length)
    .map(([id, p]) => ({ ...p, id, checkouts: checkouts[id] }));
}

/** Compact list for the system prompt. */
export function projectsForPrompt(): string {
  const list = projectsOnThisPC();
  if (!list.length) return "No projects found on this PC yet (they can be scanned with scan_projects).";
  return list
    .map((p) => {
      const where = p.checkouts.map((c) => `${c.env ? `${c.env}: ` : ""}${c.path}`).join(" | ");
      const extra = [
        p.kind ?? "",
        p.stack !== "unknown" ? p.stack : "",
        p.aliases.length ? `aka ${p.aliases.join(", ")}` : "",
        p.notes,
      ]
        .filter(Boolean)
        .join("; ");
      return `- ${p.id}${extra ? ` (${extra})` : ""} → ${where}`;
    })
    .join("\n");
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();

/** Finds the project the user means; returns several when it's ambiguous. */
export function findProjects(query: string): LocalProject[] {
  const q = norm(query);
  const words = q.split(" ").filter((w) => w.length > 1);
  const scored = projectsOnThisPC().map((p) => {
    const names = [p.id, p.name, ...p.aliases].map(norm);
    const kindWords = KIND_WORDS[p.kind ?? ""] ?? [];
    let score: number;
    if (names.includes(q)) score = 100;
    else if (names.some((n) => n.includes(q) || q.includes(n))) score = 50;
    else {
      // One point per word found in a name, plus one if a word says the kind ("backend", "app"...).
      // Whole words only ("app" must not match "apps"); words of 4+ letters may be a prefix ("mang" → "mangment").
      const nameWords = names.flatMap((n) => n.split(" "));
      const hit = (w: string) => nameWords.some((n) => n === w || (w.length >= 4 && n.startsWith(w)));
      score = words.filter(hit).length * 10;
      if (score > 0 && words.some((w) => !hit(w) && kindWords.includes(w))) score += 5;
    }
    return { p, score };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  return best === 0 ? [] : scored.filter((s) => s.score === best).map((s) => s.p);
}
