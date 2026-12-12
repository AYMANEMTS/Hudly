// Tools to hand coding work to Claude Code or Codex (see agents.ts) and follow it.

import { AGENT_KINDS, type AgentJobInfo, type AgentKind } from "../../../shared/protocol.ts";
import { AGENT_NAMES, findAgents, listAgentJobs, startAgentJob, stopAgentJob } from "../agents.ts";
import { m } from "../messages.ts";
import { type Tool } from "./pc.ts";
import { resolveCheckout } from "./projects.ts";

const pickAgent = (asked: unknown): AgentKind | string => {
  const found = findAgents();
  if (asked && AGENT_KINDS.includes(asked as AgentKind)) {
    const agent = asked as AgentKind;
    return found[agent] ? agent : m().agentNotFound(AGENT_NAMES[agent]);
  }
  return AGENT_KINDS.find((a) => found[a]) ?? m().agentNotFound(`${AGENT_NAMES.claude} / ${AGENT_NAMES.codex}`);
};

function describe(job: AgentJobInfo): string {
  const files = job.files.length
    ? job.files.map((f) => `${f.path} (+${Math.max(f.added, 0)} -${Math.max(f.removed, 0)})`).join(", ")
    : "no file changed";
  return [
    `[${job.id}] ${AGENT_NAMES[job.agent]} on ${job.project}: ${job.state}`,
    `Task: ${job.task.slice(0, 300)}`,
    job.state === "running"
      ? `Recent steps: ${
          job.steps
            .slice(-6)
            .map((s) => s.text)
            .join(" | ") || "starting"
        }`
      : "",
    job.state !== "running" ? `Changed: ${files}` : "",
    job.error ? `Error: ${job.error}` : "",
    job.summary ? `Its answer: ${job.summary.slice(0, 1500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export const AGENT_TOOLS: Tool[] = [
  {
    name: "agent_run",
    description:
      "Hand a coding task to the user's coding agent (Claude Code or Codex) in one of their projects: implement a feature, fix a bug, refactor, write tests. " +
      "It works in the background and may take minutes; this returns at once and the user follows it in the Agents view. " +
      "It edits files but does not run commands and never commits; the user sees the diff when it is done. " +
      'Use it only when the user asks for code to be written or changed by an agent ("ask Claude to...", "khli codex y9ad..."). ' +
      "Write the task in English as a complete instruction with everything the user said (the agent does not see this chat).",
    parameters: {
      type: "object",
      properties: {
        agent: {
          type: "string",
          enum: [...AGENT_KINDS],
          description: "claude (Claude Code) or codex. Default: the one installed.",
        },
        project: { type: "string", description: "Project id, name or alias" },
        env: { type: "string", enum: ["dev", "prod"], description: "Which copy, when the project has both" },
        task: { type: "string", description: "The full instruction for the agent" },
      },
      required: ["project", "task"],
      additionalProperties: false,
    },
    label: (a) => m().tools.agentRun(AGENT_NAMES[a.agent as AgentKind] ?? AGENT_NAMES.claude, String(a.project ?? "")),
    confirmDetail: (a) => String(a.task ?? ""),
    async run(args) {
      const agent = pickAgent(args.agent);
      if (!AGENT_KINDS.includes(agent as AgentKind)) return agent;
      const target = resolveCheckout(String(args.project ?? ""), args.env ? String(args.env) : undefined);
      if (typeof target === "string") return target;
      const task = String(args.task ?? "").trim();
      if (!task) return "The task is empty: ask the user what the agent should do.";
      const job = await startAgentJob({ agent: agent as AgentKind, project: target.id, path: target.path, task });
      return `Started ${AGENT_NAMES[job.agent]} on ${target.id} (job ${job.id}). It runs in the background; the user sees its progress and the diff in the Agents view (Ctrl+J). Tell the user it started, in one short sentence.`;
    },
  },
  {
    name: "agent_status",
    description:
      'What Claude Code / Codex jobs are doing or did: state, recent steps, changed files and the agent\'s answer. Use for "is Claude done?", "what did codex change?".',
    parameters: {
      type: "object",
      properties: { job: { type: "string", description: "Job id; default the latest jobs" } },
      additionalProperties: false,
    },
    label: () => m().tools.agentStatus,
    async run(args) {
      const jobs = listAgentJobs();
      const picked = args.job ? jobs.filter((j) => j.id === args.job) : jobs.slice(0, 3);
      return picked.length ? picked.map(describe).join("\n\n") : "No agent job yet.";
    },
  },
  {
    name: "agent_stop",
    description: "Stop a running Claude Code / Codex job.",
    parameters: {
      type: "object",
      properties: { job: { type: "string", description: "Job id" } },
      required: ["job"],
      additionalProperties: false,
    },
    label: () => m().tools.agentStop,
    async run(args) {
      return stopAgentJob(String(args.job)) ? "Stopped." : "No running job with that id.";
    },
  },
];
