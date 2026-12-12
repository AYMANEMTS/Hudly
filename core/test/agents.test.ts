import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentDiff,
  listAgentJobs,
  parseClaude,
  parseCodex,
  snapshot,
  startAgentJob,
  stopAgentJob,
  treeDiff,
  waitForJob,
} from "../src/agents.ts";
import { DEFAULT_PERMISSIONS, groupOf, permissionOf } from "../src/permissions.ts";

const FAKE = join(import.meta.dirname, "fixtures", "fake-agent.mjs");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "hudly-agent-"));
  git(dir, "init", "-q");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-qm", "first");
  return dir;
}

const run = (path: string, task: string) =>
  startAgentJob({ agent: "claude", project: "demo", path, task, command: process.execPath, args: [FAKE] });

describe("agent output", () => {
  it("turns Claude Code events into steps and a result", () => {
    const edit = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "C:\\p\\src\\App.tsx" } }] },
    });
    expect(parseClaude(edit)).toEqual([{ step: "Edit App.tsx" }]);
    const bash = JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }] },
    });
    expect(parseClaude(bash)).toEqual([{ step: "Run: pnpm test" }]);
    const done = parseClaude(JSON.stringify({ type: "result", subtype: "success", result: "ok", total_cost_usd: 0.5 }));
    expect(done[0].done).toEqual({ summary: "ok", error: undefined, cost: 0.5 });
    expect(parseClaude("not json")).toEqual([]);
  });

  it("reads both Codex event shapes", () => {
    const cmd = { type: "item.started", item: { type: "command_execution", command: "ls" } };
    expect(parseCodex(JSON.stringify(cmd))).toEqual([{ step: "Run: ls" }]);
    const change = { type: "item.completed", item: { type: "file_change", changes: [{ path: "/r/src/a.ts" }] } };
    expect(parseCodex(JSON.stringify(change))).toEqual([{ step: "Edit a.ts" }]);
    const msg = { type: "item.completed", item: { type: "agent_message", text: "All done" } };
    expect(parseCodex(JSON.stringify(msg))).toEqual([{ text: "All done" }]);
    expect(parseCodex(JSON.stringify({ msg: { type: "task_complete", last_agent_message: "fin" } }))).toEqual([
      { done: { summary: "fin" } },
    ]);
    expect(parseCodex(JSON.stringify({ type: "turn.failed", error: { message: "quota" } }))[0].done?.error).toBe(
      "quota",
    );
  });
});

describe("git snapshots", () => {
  it("diffs tracked and new files without touching the user's index", async () => {
    const dir = repo();
    writeFileSync(join(dir, "staged.txt"), "mine\n");
    git(dir, "add", "staged.txt");
    const statusBefore = git(dir, "status", "--porcelain");
    const before = await snapshot(dir);
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    writeFileSync(join(dir, "b.txt"), "new\n");
    const { files, diff } = await treeDiff(dir, before, await snapshot(dir));
    expect(files).toEqual([
      { path: "a.txt", added: 1, removed: 0 },
      { path: "b.txt", added: 1, removed: 0 },
    ]);
    expect(diff).toContain("+two");
    // The user's staged file is still staged, and nothing else was added to the index.
    expect(git(dir, "diff", "--cached", "--name-only").trim()).toBe("staged.txt");
    expect(statusBefore).toContain("A  staged.txt");
  });
});

describe("agent jobs", () => {
  it("runs an agent, streams its steps and keeps the diff", async () => {
    const dir = repo();
    const job = await run(dir, "add a line");
    expect(job.state).toBe("running");
    const done = await waitForJob(job.id);
    expect(done?.state).toBe("done");
    expect(done?.summary).toBe("Did: add a line");
    expect(done?.cost).toBe(0.12);
    expect(done?.steps.map((s) => s.text)).toEqual(["Read a.txt", "Edit a.txt"]);
    expect(done?.files.map((f) => f.path)).toEqual(["a.txt", "new.txt"]);
    expect(agentDiff(job.id)).toContain("+fresh");
    // Nothing is committed.
    expect(git(dir, "log", "--oneline").trim().split("\n")).toHaveLength(1);
  });

  it.runIf(process.platform === "win32")("starts an agent installed as a .cmd script (npm)", async () => {
    const bin = mkdtempSync(join(tmpdir(), "hudly bin "));
    const cmd = join(bin, "claude.cmd");
    writeFileSync(cmd, `@"${process.execPath}" "${FAKE}" %*\r\n`);
    const job = await startAgentJob({ agent: "claude", project: "demo", path: repo(), task: "via cmd", command: cmd });
    const done = await waitForJob(job.id);
    expect(done?.state).toBe("done");
    expect(done?.summary).toBe("Did: via cmd");
  });

  it("reports a failed run", async () => {
    const job = await run(repo(), "please fail");
    const done = await waitForJob(job.id);
    expect(done?.state).toBe("failed");
    expect(done?.error).toBe("it broke");
  });

  it("stops a running job and refuses a second one on the same folder", async () => {
    const dir = repo();
    const job = await run(dir, "slow task");
    await expect(run(dir, "another")).rejects.toThrow(/already working/);
    expect(stopAgentJob(job.id)).toBe(true);
    const done = await waitForJob(job.id);
    expect(done?.state).toBe("stopped");
    expect(listAgentJobs()[0].id).toBe(job.id);
  });

  it("refuses a folder that is not a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hudly-nogit-"));
    await expect(run(dir, "x")).rejects.toThrow(/not a git repository/);
  });

  it("asks before starting an agent, not before reading its status", () => {
    expect(groupOf("agent_run")).toBe("agents");
    expect(permissionOf("agent_run", DEFAULT_PERMISSIONS)).toBe("ask");
    expect(permissionOf("agent_status", DEFAULT_PERMISSIONS)).toBe("allow");
  });
});
