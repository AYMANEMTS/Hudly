// MCP client: the user adds MCP servers in Settings → MCP (a command started on this PC, or a URL),
// and their tools join the assistant's own. Servers are third-party code, so:
// - their tools are in the "mcp" permission group, which asks before every call by default;
// - what they return is data for the model, never instructions (the prompt says so);
// - secrets (environment values, bearer token) are DPAPI-encrypted in the key store, and a
//   command only gets a short list of system variables plus its own, never the core's environment.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { McpServerInfo } from "../../shared/protocol.ts";
import { loadMcpServers, type McpServerConfig, saveMcpServers } from "./config.ts";
import { deleteKey, getKey, setKey } from "./keys.ts";
import { m } from "./messages.ts";
import { type Tool, truncate } from "./tools/pc.ts";

const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;
/** OpenAI and Gemini accept tool names of at most 64 letters, digits, _ and -. */
const MAX_NAME = 64;

interface RemoteTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

interface Live {
  client?: Client;
  state: McpServerInfo["state"];
  message?: string;
  tools: RemoteTool[];
  /** Last lines the server wrote to stderr: the best clue when it fails to start. */
  stderr: string;
}

const live = new Map<string, Live>();
const listeners = new Set<() => void>();
/** Model-facing tool name → server and tool, rebuilt whenever a server's tools change. */
let catalog: Tool[] = [];

export function onMcpChange(fn: () => void): void {
  listeners.add(fn);
}

function changed(): void {
  catalog = buildCatalog();
  for (const fn of listeners) fn();
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "x";

/** "mcp__github__search_issues": unique, at most 64 characters. */
export function toolName(serverId: string, tool: string, taken: Set<string>): string {
  const base = `mcp__${slug(serverId).slice(0, 20)}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, MAX_NAME);
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, MAX_NAME - String(i).length - 1)}_${i}`;
  taken.add(name);
  return name;
}

function buildCatalog(): Tool[] {
  const servers = loadMcpServers();
  const taken = new Set<string>();
  const out: Tool[] = [];
  for (const [id, entry] of live) {
    const cfg = servers[id];
    if (!cfg || entry.state !== "ready") continue;
    for (const t of entry.tools) {
      out.push({
        name: toolName(id, t.name, taken),
        description: `[${cfg.name}] ${t.description ?? t.name}`.slice(0, 1024),
        parameters: { type: "object", properties: {}, ...t.inputSchema },
        label: () => m().tools.mcp(cfg.name, t.name),
        run: (args) => callTool(id, t.name, args),
      });
    }
  }
  return out;
}

/** Tools of every connected server, ready for the model. */
export function mcpTools(): Tool[] {
  return catalog;
}

interface Content {
  type: string;
  text?: string;
  uri?: string;
  resource?: { text?: string; uri?: string };
}

/** An MCP tool result as plain text for the model: text kept, images and audio named only. */
export function resultText(res: {
  content?: unknown;
  structuredContent?: unknown;
  isError?: unknown;
  toolResult?: unknown;
}): string {
  // Servers on the oldest protocol answer {toolResult} instead of {content}.
  if (!res.content && res.toolResult !== undefined) return truncate(JSON.stringify(res.toolResult));
  const parts = ((res.content ?? []) as Content[]).map((c) => {
    if (c.type === "text") return c.text ?? "";
    if (c.type === "resource") return c.resource?.text ?? c.resource?.uri ?? "";
    if (c.type === "resource_link") return c.uri ?? "";
    return `[${c.type}]`;
  });
  let text = parts.filter(Boolean).join("\n");
  if (!text && res.structuredContent !== undefined) text = JSON.stringify(res.structuredContent);
  return truncate(`${res.isError ? "Error from the tool: " : ""}${text || "(no output)"}`);
}

async function callTool(id: string, name: string, args: Record<string, unknown>): Promise<string> {
  const client = live.get(id)?.client;
  if (!client) return m().mcpStopped;
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
  return resultText(res);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(m().mcpTimeout(ms / 1000))), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e: unknown) => (clearTimeout(timer), reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}

/** Environment values are stored as one encrypted "KEY=value" block per server. */
export function parseEnv(text: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const key = eq > 0 ? line.slice(0, eq).trim() : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(m().mcpBadEnv(line.slice(0, 40)));
    env[key] = line.slice(eq + 1).trim();
  }
  return env;
}

const newClient = () => new Client({ name: "hudly", version: "0.1.0" });

async function open(cfg: McpServerConfig, entry: Live): Promise<Client> {
  const secret = cfg.keyId ? getKey(cfg.keyId) : undefined;
  if (cfg.url) {
    const url = new URL(cfg.url);
    const requestInit = secret ? { headers: { Authorization: `Bearer ${secret}` } } : undefined;
    const client = newClient();
    try {
      await withTimeout(client.connect(new StreamableHTTPClientTransport(url, { requestInit })), CONNECT_TIMEOUT_MS);
      return client;
    } catch (err) {
      // Older servers only speak the SSE transport.
      const old = newClient();
      try {
        await withTimeout(old.connect(new SSEClientTransport(url, { requestInit })), CONNECT_TIMEOUT_MS);
        return old;
      } catch {
        throw err;
      }
    }
  }
  const transport = new StdioClientTransport({
    command: cfg.command ?? "",
    args: cfg.args ?? [],
    env: parseEnv(secret),
    stderr: "pipe",
  });
  transport.stderr?.on("data", (d: Buffer) => (entry.stderr = (entry.stderr + d.toString()).slice(-600)));
  const client = newClient();
  try {
    await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS);
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
  return client;
}

async function listAll(client: Client): Promise<RemoteTool[]> {
  const tools: RemoteTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...(page.tools as RemoteTool[]));
    cursor = page.nextCursor;
  } while (cursor && tools.length < 500);
  return tools;
}

function failure(err: unknown, entry: Live, cfg: McpServerConfig): string {
  const e = err as { code?: string; message?: string };
  if (e.code === "ENOENT") return m().mcpNotFound(cfg.command ?? "");
  const why = e.message ?? String(err);
  const tail = entry.stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 300);
  return tail && !why.includes(tail) ? `${why} (${tail})` : why;
}

async function disconnect(id: string): Promise<void> {
  const entry = live.get(id);
  live.delete(id);
  if (entry?.client) {
    entry.client.onclose = undefined;
    await entry.client.close().catch(() => {});
  }
}

/** (Re)connects one server and lists its tools. Resolves once it is ready or has failed. */
export async function connectMcp(id: string): Promise<void> {
  await disconnect(id);
  const cfg = loadMcpServers()[id];
  if (!cfg) return changed();
  const entry: Live = { state: cfg.enabled ? "connecting" : "off", tools: [], stderr: "" };
  live.set(id, entry);
  changed();
  if (!cfg.enabled) return;
  try {
    const client = await open(cfg, entry);
    if (live.get(id) !== entry) return void client.close().catch(() => {}); // replaced meanwhile
    entry.client = client;
    entry.tools = await withTimeout(listAll(client), CONNECT_TIMEOUT_MS);
    entry.state = "ready";
    entry.message = undefined;
    client.onclose = () => {
      if (live.get(id) !== entry) return;
      entry.state = "error";
      entry.message = m().mcpStopped;
      entry.client = undefined;
      changed();
    };
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      entry.tools = await listAll(client).catch(() => entry.tools);
      changed();
    });
  } catch (err) {
    if (live.get(id) !== entry) return;
    entry.state = "error";
    entry.message = failure(err, entry, cfg);
    entry.client = undefined;
  }
  changed();
}

/** At start: every enabled server, in parallel, without waiting. */
export function startMcp(): void {
  for (const id of Object.keys(loadMcpServers())) void connectMcp(id);
}

export async function stopMcp(): Promise<void> {
  await Promise.all([...live.keys()].map(disconnect));
}

/** "npx -y @scope/server --dir \"C:\\My files\"" → command + args. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of line.matchAll(re)) out.push(match[1] ?? match[2] ?? match[3]);
  return out;
}

export function mcpStatus(): McpServerInfo[] {
  return Object.entries(loadMcpServers()).map(([id, cfg]) => {
    const entry = live.get(id);
    return {
      id,
      name: cfg.name,
      enabled: cfg.enabled,
      command: cfg.command
        ? [cfg.command, ...(cfg.args ?? [])].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")
        : undefined,
      url: cfg.url,
      envNames: cfg.envNames ?? [],
      hasSecret: Boolean(cfg.keyId && getKey(cfg.keyId)),
      state: entry?.state ?? (cfg.enabled ? "connecting" : "off"),
      message: entry?.message,
      tools: entry?.tools.map((t) => t.name) ?? [],
    };
  });
}

export interface SaveMcp {
  id?: string;
  name: string;
  command?: string;
  url?: string;
  /** KEY=value lines (command) or a bearer token (URL). Empty while editing keeps the saved one. */
  secret?: string;
}

function uniqueId(name: string, servers: Record<string, McpServerConfig>): string {
  const base = slug(name).slice(0, 30);
  let id = base;
  for (let i = 2; servers[id]; i++) id = `${base}-${i}`;
  return id;
}

/** Adds or edits a server, then connects it. Returns its id; the result shows in mcpStatus(). */
export async function saveMcp(req: SaveMcp): Promise<string> {
  const servers = loadMcpServers();
  const name = req.name.trim().slice(0, 40);
  if (!name) throw new Error(m().mcpNeedsName);
  const old = req.id ? servers[req.id] : undefined;
  if (req.id && !old) throw new Error(m().mcpUnknown);
  const id = req.id ?? uniqueId(name, servers);
  const cfg: McpServerConfig = { name, enabled: old?.enabled ?? true, keyId: old?.keyId };
  const url = req.url?.trim();
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(m().mcpBadUrl);
    }
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error(m().mcpBadUrl);
    cfg.url = parsed.href;
  } else {
    const [command, ...args] = splitCommand(req.command?.trim() ?? "");
    if (!command) throw new Error(m().mcpNeedsCommand);
    cfg.command = command;
    cfg.args = args;
  }
  const secret = req.secret?.trim();
  if (secret) {
    const keyId = `mcp-${id}`;
    if (cfg.command) cfg.envNames = Object.keys(parseEnv(secret)); // throws on a bad line, before saving
    await setKey(keyId, secret);
    cfg.keyId = keyId;
  } else if (old && Boolean(old.url) === Boolean(cfg.url)) {
    cfg.envNames = old.envNames;
  } else if (cfg.keyId) {
    // Switched between command and URL: an env block is not a token, and the other way round.
    deleteKey(cfg.keyId);
    cfg.keyId = undefined;
  }
  saveMcpServers({ ...servers, [id]: cfg });
  await connectMcp(id);
  return id;
}

export async function removeMcp(id: string): Promise<void> {
  const servers = loadMcpServers();
  const cfg = servers[id];
  if (!cfg) return;
  await disconnect(id);
  if (cfg.keyId) deleteKey(cfg.keyId);
  delete servers[id];
  saveMcpServers(servers);
  changed();
}

export async function setMcpEnabled(id: string, enabled: boolean): Promise<void> {
  const servers = loadMcpServers();
  if (!servers[id]) return;
  servers[id] = { ...servers[id], enabled };
  saveMcpServers(servers);
  await connectMcp(id);
}

interface ImportedServer {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/**
 * The JSON that MCP servers document for other apps: {"mcpServers": {...}} (Claude Desktop, Cursor)
 * or {"servers": {...}} (VS Code). Each entry becomes a server; env values and an
 * "Authorization: Bearer" header go to the key store like a typed secret.
 */
export async function importMcp(json: string): Promise<string[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(m().mcpImportBad);
  }
  const root = (parsed ?? {}) as { mcpServers?: unknown; servers?: unknown };
  const map = (root.mcpServers ?? root.servers ?? parsed) as Record<string, ImportedServer>;
  const entries = Object.entries(map ?? {}).filter(([, s]) => s && typeof s === "object" && (s.command || s.url));
  if (!entries.length) throw new Error(m().mcpImportBad);
  const ids: string[] = [];
  for (const [name, s] of entries) {
    const auth = Object.entries(s.headers ?? {}).find(([k]) => k.toLowerCase() === "authorization")?.[1];
    const secret = s.url
      ? auth?.replace(/^Bearer\s+/i, "")
      : Object.entries(s.env ?? {})
          .map(([k, v]) => `${k}=${v}`)
          .join("\n");
    const command = s.command
      ? [s.command, ...(s.args ?? [])].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")
      : undefined;
    ids.push(await saveMcp({ name, command, url: s.url, secret }));
  }
  return ids;
}
