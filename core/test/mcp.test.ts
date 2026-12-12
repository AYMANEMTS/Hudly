import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DATA_DIR } from "../src/paths.ts";
import {
  importMcp,
  mcpStatus,
  mcpTools,
  parseEnv,
  removeMcp,
  resultText,
  saveMcp,
  setMcpEnabled,
  splitCommand,
  stopMcp,
  toolName,
} from "../src/mcp.ts";
import { getKey } from "../src/keys.ts";
import { DEFAULT_PERMISSIONS, groupOf, permissionOf } from "../src/permissions.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-echo.mjs");
const COMMAND = `"${process.execPath}" "${FIXTURE}"`;
const settings = () => readFileSync(join(DATA_DIR, "settings.json"), "utf8");
const status = (id: string) => mcpStatus().find((s) => s.id === id);
const tool = (suffix: string) => mcpTools().find((t) => t.name.endsWith(`__${suffix}`));

afterAll(() => stopMcp());

describe("mcp helpers", () => {
  it("splits a command line, keeping quoted parts", () => {
    expect(splitCommand(`npx -y @scope/server --dir "C:\\My files" 'a b'`)).toEqual([
      "npx",
      "-y",
      "@scope/server",
      "--dir",
      "C:\\My files",
      "a b",
    ]);
  });

  it("reads NAME=value lines and refuses anything else", () => {
    expect(parseEnv("A=1\n# note\n\nB_2 = x=y ")).toEqual({ A: "1", B_2: "x=y" });
    expect(() => parseEnv("not a variable")).toThrow();
    expect(() => parseEnv("1BAD=x")).toThrow();
  });

  it("makes tool names the models accept", () => {
    const taken = new Set<string>();
    const a = toolName("My Server!", "search issues", taken);
    expect(a).toBe("mcp__my_server__search_issues");
    expect(toolName("My Server!", "search issues", taken)).toBe("mcp__my_server__search_issues_2");
    const long = toolName("s", "x".repeat(100), taken);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("turns a result into text for the model", () => {
    expect(
      resultText({
        content: [
          { type: "text", text: "hi" },
          { type: "image", data: "x" },
        ],
      }),
    ).toBe("hi\n[image]");
    expect(resultText({ content: [{ type: "text", text: "no" }], isError: true })).toBe("Error from the tool: no");
    expect(resultText({ content: [], structuredContent: { a: 1 } })).toBe('{"a":1}');
    expect(resultText({ content: [] })).toBe("(no output)");
  });

  it("puts every MCP tool in its own permission group, which asks by default", () => {
    expect(groupOf("mcp__github__search")).toBe("mcp");
    expect(DEFAULT_PERMISSIONS.mcp).toBe("ask");
    expect(permissionOf("mcp__github__search", DEFAULT_PERMISSIONS)).toBe("ask");
  });
});

describe("mcp servers", () => {
  it("starts a server, lists its tools and calls them", async () => {
    process.env.HUDLY_TOKEN = "core-secret";
    const id = await saveMcp({ name: "Echo", command: COMMAND, secret: "GREETING=salam" });
    const s = status(id);
    expect(s?.state, s?.message).toBe("ready");
    expect(s?.tools.sort()).toEqual(["echo", "fail", "whoami"]);
    expect(s?.envNames).toEqual(["GREETING"]);
    expect(s?.hasSecret).toBe(true);

    const ctx = { confirm: async () => true };
    expect(await tool("echo")!.run({ text: "hello" }, ctx)).toBe("echo: hello");
    // The server gets its own variables, never the core's environment.
    expect(JSON.parse(await tool("whoami")!.run({}, ctx))).toEqual({ greeting: "salam", leaked: null });
    expect(await tool("fail")!.run({}, ctx)).toBe("Error from the tool: it broke");
    expect(tool("echo")!.label({})).toBe("Echo: echo");
  }, 30_000);

  it("keeps secrets out of settings.json", () => {
    expect(settings()).not.toContain("salam");
    expect(settings()).toContain("GREETING");
    expect(getKey("mcp-echo")).toBe("GREETING=salam");
  });

  it("keeps the saved secret when an edit leaves it empty", async () => {
    await saveMcp({ id: "echo", name: "Echo", command: COMMAND });
    expect(getKey("mcp-echo")).toBe("GREETING=salam");
    expect(status("echo")?.envNames).toEqual(["GREETING"]);
  }, 30_000);

  it("turns a server off and on", async () => {
    await setMcpEnabled("echo", false);
    expect(status("echo")?.state).toBe("off");
    expect(tool("echo")).toBeUndefined();
    await setMcpEnabled("echo", true);
    expect(status("echo")?.state).toBe("ready");
  }, 30_000);

  it("says plainly when the command does not exist", async () => {
    const id = await saveMcp({ name: "Missing", command: "hudly-no-such-command --x" });
    const s = status(id);
    expect(s?.state).toBe("error");
    expect(s?.message).toContain("hudly-no-such-command");
    await removeMcp(id);
  }, 30_000);

  it("refuses a bad URL or an empty command", async () => {
    await expect(saveMcp({ name: "X", url: "ftp://example.com" })).rejects.toThrow();
    await expect(saveMcp({ name: "X", command: "  " })).rejects.toThrow();
    await expect(saveMcp({ name: " ", command: "npx x" })).rejects.toThrow();
  });

  it("imports the JSON other apps use", async () => {
    const json = JSON.stringify({
      mcpServers: { "Echo two": { command: process.execPath, args: [FIXTURE], env: { GREETING: "hi" } } },
    });
    const [id] = await importMcp(json);
    expect(status(id)?.state).toBe("ready");
    expect(status(id)?.envNames).toEqual(["GREETING"]);
    expect(settings()).not.toContain('"hi"');
    await expect(importMcp("{}")).rejects.toThrow();
    await expect(importMcp("not json")).rejects.toThrow();
  }, 30_000);

  it("removes a server with its secret", async () => {
    await removeMcp("echo");
    expect(status("echo")).toBeUndefined();
    expect(getKey("mcp-echo")).toBeUndefined();
    expect(mcpTools().every((t) => !t.name.startsWith("mcp__echo__"))).toBe(true);
  });
});
