// Tools that let the assistant know what the user worked on: git activity across all projects and,
// when the user allows it in Settings → Work, their Claude Code / Codex sessions.

import { loadConfig } from "../config.ts";
import { findProjects, projectsOnThisPC } from "../projects.ts";
import { type Period, projectBrief, workReport } from "../work.ts";
import { type Tool, truncate } from "./pc.ts";
import { m } from "../messages.ts";

const PERIODS: Period[] = ["today", "yesterday", "last_7_days", "last_30_days"];

export const WORK_TOOLS: Tool[] = [
  {
    name: "work_activity",
    description:
      "What the user worked on in a period: their own git commits in every project (all branches), files changed but not committed, " +
      "and (if allowed) what they asked Claude Code / Codex, grouped by project. Use for 'what did I do today/yesterday', standups, " +
      "weekly summaries, timesheets, or 'what was I doing on X'.",
    parameters: {
      type: "object",
      properties: {
        period: { type: "string", enum: PERIODS, description: "Default today" },
        project: { type: "string", description: "Only this project (id, name or alias). Leave empty for all." },
      },
      additionalProperties: false,
    },
    label: (a) =>
      m().tools.work(
        a.project ? String(a.project) : undefined,
        m().periods[String(a.period ?? "today")] ?? String(a.period).replace(/_/g, " "),
      ),
    async run(args) {
      const period = PERIODS.includes(args.period as Period) ? (args.period as Period) : "today";
      let projects = projectsOnThisPC();
      if (args.project) {
        projects = findProjects(String(args.project));
        if (!projects.length)
          return `No project matches "${args.project}". Projects: ${projectsOnThisPC()
            .map((p) => p.id)
            .join(", ")}.`;
      }
      const report = await workReport(period, {
        projects: args.project ? projects : undefined,
        agents: loadConfig().work.agentSessions,
      });
      // One project with nothing in the period: point to the tool that shows where it stands.
      const hint =
        args.project && report.includes("No commits, uncommitted")
          ? "\nFor where this project stands overall, call project_context."
          : "";
      return truncate(report + hint, 12_000);
    },
  },
  {
    name: "project_context",
    description:
      "Everything about one project to understand it or say where things stand: its AGENTS.md / CLAUDE.md / README, recent commits " +
      "from everyone, the branch and uncommitted files of each copy, and the latest Claude Code / Codex sessions there (if allowed). " +
      "Use for 'where am I on X' / 'fin wslt f X', 'what is X', 'what changed in X', or before explaining or planning work on a project. Read-only: it opens nothing.",
    parameters: {
      type: "object",
      properties: { project: { type: "string", description: "Project id, name or alias" } },
      required: ["project"],
      additionalProperties: false,
    },
    label: (a) => m().tools.reading(String(a.project)),
    async run(args) {
      const matches = findProjects(String(args.project ?? ""));
      if (!matches.length)
        return `No project matches "${args.project}". Projects: ${projectsOnThisPC()
          .map((p) => p.id)
          .join(", ")}.`;
      if (matches.length > 1)
        return `Several projects match: ${matches.map((p) => p.id).join(", ")}. Ask the user which one.`;
      return truncate(await projectBrief(matches[0], loadConfig().work.agentSessions), 12_000);
    },
  },
];
