import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Checkout, findProjects, type LocalProject, projectsOnThisPC, scanProjects } from "../projects.ts";
import { powershell, type Tool } from "./pc.ts";
import { m } from "../messages.ts";

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function branchOf(path: string): Promise<string> {
  try {
    const head = (await readFile(join(path, ".git", "HEAD"), "utf8")).trim();
    return head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 8);
  } catch {
    return "?";
  }
}

/** Opens a folder in VS Code (default), File Explorer or a terminal. */
export async function launch(
  app: string,
  path: string,
  signal: AbortSignal,
): Promise<{ code: number | null; output: string }> {
  const quoted = psQuote(`"${path}"`);
  switch (app) {
    case "explorer":
      return powershell(`Start-Process -FilePath explorer.exe -ArgumentList ${quoted}`, signal, 20_000);
    case "terminal":
      return powershell(
        `if (Get-Command wt -ErrorAction SilentlyContinue) { Start-Process -FilePath wt -ArgumentList '-d', ${quoted} } ` +
          `else { Start-Process -FilePath powershell -WorkingDirectory ${psQuote(path)} }`,
        signal,
        20_000,
      );
    default:
      // code.cmd opens a console for a moment; hide it.
      return powershell(`Start-Process -FilePath code -ArgumentList ${quoted} -WindowStyle Hidden`, signal, 20_000);
  }
}

function describeChoice(projects: LocalProject[]): string {
  return projects.map((p) => `${p.id} (${p.checkouts.map((c) => c.env ?? c.path).join(", ")})`).join("; ");
}

export const PROJECT_TOOLS: Tool[] = [
  {
    name: "list_projects",
    description:
      "List the user's code projects on this PC: id, stack, aliases, notes, and each local copy (path, dev/prod, current git branch).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.listProjects,
    async run() {
      const list = projectsOnThisPC();
      if (!list.length) return "No projects on this PC yet. Call scan_projects.";
      const rows = await Promise.all(
        list.map(async (p) => {
          const copies = await Promise.all(
            p.checkouts.map(async (c) => `    ${c.env ?? "-"}: ${c.path} [branch ${await branchOf(c.path)}]`),
          );
          return [
            `${p.id} — ${p.stack}${p.aliases.length ? ` — aka ${p.aliases.join(", ")}` : ""}${p.notes ? ` — ${p.notes}` : ""}`,
            ...copies,
          ].join("\n");
        }),
      );
      return rows.join("\n");
    },
  },
  {
    name: "open_project",
    description:
      "Open one of the user's projects in VS Code (default), File Explorer or a terminal. " +
      "Use the project id or a name/alias the user said. If it returns a choice, ask the user which one.",
    parameters: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project id, name or alias, e.g. 'shop backend'" },
        env: {
          type: "string",
          enum: ["dev", "prod"],
          description: "Which copy, when the project exists in dev and prod",
        },
        app: { type: "string", enum: ["vscode", "explorer", "terminal"], description: "Default vscode" },
      },
      required: ["project"],
      additionalProperties: false,
    },
    label: (a) => m().tools.openProject(`${a.project}${a.env ? ` (${a.env})` : ""}`, String(a.app ?? "vscode")),
    async run(args, ctx) {
      const matches = findProjects(String(args.project ?? ""));
      if (matches.length === 0) {
        const ids = projectsOnThisPC()
          .map((p) => p.id)
          .join(", ");
        return `No project matches "${args.project}". Projects on this PC: ${ids || "none (call scan_projects)"}.`;
      }
      if (matches.length > 1) return `Several projects match: ${describeChoice(matches)}. Ask the user which one.`;

      const project = matches[0];
      let copies: Checkout[] = project.checkouts;
      if (args.env) copies = copies.filter((c) => c.env === args.env);
      if (copies.length === 0) {
        return `${project.id} has no ${args.env} copy on this PC. Copies: ${project.checkouts.map((c) => `${c.env ?? "?"}: ${c.path}`).join(" | ")}`;
      }
      if (copies.length > 1) {
        return `${project.id} exists ${copies.length} times on this PC: ${copies.map((c) => `${c.env ?? "?"}: ${c.path}`).join(" | ")}. Ask the user which one (dev or prod).`;
      }

      const app = String(args.app ?? "vscode");
      const { code, output } = await launch(app, copies[0].path, ctx.signal);
      return code === 0 ? `Opened ${project.id} (${copies[0].path}) in ${app}.` : `Could not open it: ${output}`;
    },
  },
  {
    name: "scan_projects",
    description:
      "Look again for git projects in this PC's project folders (projectRoots in profile.local.json). Use when a project the user mentions is missing.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.scanProjects,
    async run() {
      const { found, added } = await scanProjects();
      return `Found ${found} repos. ${added.length ? `New: ${added.join(", ")}.` : "No new project."}`;
    },
  },
];
