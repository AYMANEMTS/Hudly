// A tiny MCP server over stdio, for tests: echo, whoami (shows what environment it got), fail.
/* global process, console */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "echo", version: "1.0.0" });
server.registerTool(
  "echo",
  { description: "Repeats the text", inputSchema: { text: z.string() } },
  async ({ text }) => ({
    content: [{ type: "text", text: `echo: ${text}` }],
  }),
);
server.registerTool("whoami", { description: "Shows the environment it received" }, async () => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({ greeting: process.env.GREETING ?? null, leaked: process.env.HUDLY_TOKEN ?? null }),
    },
  ],
}));
server.registerTool("fail", { description: "Always fails" }, async () => ({
  content: [{ type: "text", text: "it broke" }],
  isError: true,
}));
console.error("echo server ready");
await server.connect(new StdioServerTransport());
