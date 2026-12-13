import { formatMatches, searchCode, type SearchRoot } from "../codesearch.ts";
import { m } from "../messages.ts";
import { projectsOnThisPC } from "../projects.ts";
import type { Tool } from "./pc.ts";
import { resolveCheckout } from "./projects.ts";

/** One folder per project: the dev copy when there are two, so a search does not list everything twice. */
function allRoots(): SearchRoot[] {
  return projectsOnThisPC().map((p) => {
    const copy = p.checkouts.find((c) => c.env === "dev") ?? p.checkouts[0];
    return { id: p.id, path: copy.path };
  });
}

export const CODE_TOOLS: Tool[] = [
  {
    name: "code_search",
    description:
      "Search the code of the user's projects (ripgrep or git grep; read-only). Use it to find where something is defined or used, an error message, a config key, a TODO. Skips ignored, binary and secret files. Returns file:line: text per match; read more of a file with read_file (project folder + file).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to find (exact text unless regex is true)" },
        project: { type: "string", description: "Project name or alias; omit to search every project" },
        env: { type: "string", enum: ["prod", "dev"], description: "Which copy, when a project has both" },
        regex: { type: "boolean", description: "Treat query as a regular expression" },
        files: { type: "string", description: "Only files matching this glob, e.g. *.php or src/**/*.ts" },
        max: { type: "number", description: "Maximum matches (default 40, max 150)" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    label: (a) => m().tools.codeSearch(String(a.query ?? ""), a.project ? String(a.project) : ""),
    async run(args, ctx) {
      const query = String(args.query ?? "");
      if (!query.trim()) return "Give something to search for.";
      let roots: SearchRoot[];
      if (args.project) {
        const found = resolveCheckout(String(args.project), args.env ? String(args.env) : undefined);
        if (typeof found === "string") return found;
        roots = [found];
      } else {
        roots = allRoots();
        if (!roots.length) return "No projects on this PC yet (call scan_projects).";
      }
      const max = Math.min(Math.max(Number(args.max) || 40, 1), 150);
      const result = await searchCode(roots, {
        query,
        regex: args.regex === true,
        glob: args.files ? String(args.files) : undefined,
        max,
        signal: ctx.signal,
      });
      return formatMatches(query, roots, result);
    },
  },
];
