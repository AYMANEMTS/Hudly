import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { apiKeyFor, type OpenAICompatibleProvider } from "../config.ts";
import { PC_TOOLS, type Tool, truncate } from "../tools/pc.ts";
import { BROWSER_TOOLS } from "../tools/browser.ts";
import { DESKTOP_TOOLS } from "../tools/desktop.ts";
import { PROJECT_TOOLS } from "../tools/projects.ts";
import { CODE_TOOLS } from "../tools/code.ts";
import { WORK_TOOLS } from "../tools/work.ts";
import { MEMORY_TOOLS } from "../tools/memory.ts";
import { auditDetail, logAction } from "../audit.ts";
import { groupOf, permissionOf } from "../permissions.ts";
import { SESSIONS_DIR } from "../sessions.ts";
import { unreachableReason } from "../health.ts";
import type { ReplyUsage } from "../../../shared/protocol.ts";

const BUILT_IN: Tool[] = [
  ...MEMORY_TOOLS,
  ...PROJECT_TOOLS,
  ...CODE_TOOLS,
  ...WORK_TOOLS,
  ...PC_TOOLS,
  ...BROWSER_TOOLS,
  ...DESKTOP_TOOLS,
  ...AGENT_TOOLS,
  ...SCREEN_TOOLS,
];

/** Built-in tools plus those of every connected MCP server (they change as servers come and go). */
const allTools = (): Tool[] => [...BUILT_IN, ...mcpTools()];
import { type ChatEvent, type ChatRequest, friendlyError, ProviderError } from "./types.ts";
import { m } from "../messages.ts";
import { mcpTools } from "../mcp.ts";
import { AGENT_TOOLS } from "../tools/agents.ts";
import { SCREEN_TOOLS } from "../tools/screen.ts";

type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ToolSpec = OpenAI.Chat.Completions.ChatCompletionTool;

/** Keep the last N user/assistant messages so long chats stay within context. */
const MAX_HISTORY = 40;
/** Max model <-> tools round trips for one user message. */
// Browsing takes many small steps (open, read, click, type...).
const MAX_ROUNDS = 20;

function loadHistory(id: string): Message[] {
  const file = join(SESSIONS_DIR, `${id}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Message[]) : [];
}

function saveHistory(id: string, messages: Message[]): void {
  mkdirSync(SESSIONS_DIR, { recursive: true });
  writeFileSync(join(SESSIONS_DIR, `${id}.json`), JSON.stringify(messages.slice(-MAX_HISTORY), null, 2));
}

function client(p: OpenAICompatibleProvider): OpenAI {
  return new OpenAI({
    baseURL: p.baseUrl,
    // Local servers (Ollama, LM Studio) ignore the key but the SDK requires one.
    apiKey: apiKeyFor(p) ?? "not-needed",
    maxRetries: 0, // retries are handled below, per model
    // A busy upstream can take 20s+ just to say no; give up and move on instead.
    timeout: (p.timeoutSeconds ?? 25) * 1000,
  });
}

/** Model + attempt order: each model is tried `attempts` times before the next one. */
function plan(p: OpenAICompatibleProvider, models = [p.model, ...(p.fallbackModels ?? [])]): string[] {
  const attempts = p.attempts ?? 1;
  return models.flatMap((m) => Array.from({ length: attempts }, () => m));
}

/**
 * What went wrong, and whether trying the next model could help. A refused key or a server
 * that can't be reached at all fails the same way for every model, so those are fatal here
 * (the backup AI, if any, takes over in index.ts).
 */
export function describe(err: unknown, p: Pick<OpenAICompatibleProvider, "baseUrl" | "label">) {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof OpenAI.APIConnectionError && !(err instanceof OpenAI.APIConnectionTimeoutError)) {
    const why = unreachableReason(err.cause ?? err, false);
    return {
      message: m().cantReach(p.label ?? m().theAi, p.baseUrl, why),
      fatal: true,
    };
  }
  const status = err instanceof OpenAI.APIError ? err.status : undefined;
  return { message, fatal: status === 401 };
}

const toolSpecs = (): ToolSpec[] =>
  allTools().map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));

/** A tool call as streamed, plus any provider-specific fields (Gemini's thought signature) to send back unchanged. */
interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  extra: Record<string, unknown>;
}

interface Turn {
  text: string;
  calls: ToolCall[];
  model: string;
  usage?: ReplyUsage;
}

/** Servers that refused stream_options: they are asked again without it (no token counts). */
const NO_USAGE = new Set<string>();

/** The usage chunk: OpenAI fields, plus the cost OpenRouter adds. */
function readUsage(u: unknown): ReplyUsage | undefined {
  if (!u || typeof u !== "object") return undefined;
  const { prompt_tokens, completion_tokens, cost } = u as Record<string, unknown>;
  if (typeof prompt_tokens !== "number" && typeof completion_tokens !== "number") return undefined;
  return {
    input: typeof prompt_tokens === "number" ? prompt_tokens : 0,
    output: typeof completion_tokens === "number" ? completion_tokens : 0,
    ...(typeof cost === "number" ? { cost } : {}),
  };
}

/** Adds the usage of one round to the reply's. */
export function addUsage(a: ReplyUsage | undefined, b: ReplyUsage | undefined): ReplyUsage | undefined {
  if (!a || !b) return a ?? b;
  const cost = a.cost !== undefined && b.cost !== undefined ? a.cost + b.cost : undefined;
  return { input: a.input + b.input, output: a.output + b.output, ...(cost !== undefined ? { cost } : {}) };
}

/**
 * One model call, streamed. Tries the models in order until one answers.
 * A model that can't use tools is retried once without them (it can still chat).
 */
async function* streamTurn(
  api: OpenAI,
  p: OpenAICompatibleProvider,
  messages: Message[],
  models: string[],
  specs: ToolSpec[],
  separate: boolean,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent, Turn> {
  const queue = models.map((model) => ({ model, tools: specs.length > 0 }));
  const failures: string[] = [];
  const idleMs = (p.timeoutSeconds ?? 25) * 1000;

  for (let i = 0; i < queue.length; i++) {
    const { model, tools } = queue[i];
    if (i > 0) {
      const prev = queue[i - 1];
      yield {
        type: "tool",
        name: prev.model === model ? m().noToolsRetry(model) : m().busyTrying(prev.model, model),
      };
      await sleep(300, undefined, { signal });
    }

    let text = "";
    let usedModel = model;
    let usage: ReplyUsage | undefined;
    const askUsage = !NO_USAGE.has(p.baseUrl);
    const calls: ToolCall[] = [];
    // Watchdog: a stream that goes quiet for too long counts as a failure.
    const attempt = new AbortController();
    const onAbort = () => attempt.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let idle = setTimeout(() => attempt.abort(), idleMs);
    const progress = () => {
      clearTimeout(idle);
      idle = setTimeout(() => attempt.abort(), idleMs);
    };

    try {
      const stream = await api.chat.completions.create(
        {
          model,
          messages,
          stream: true,
          // Token counts arrive in one last chunk with no choices.
          ...(askUsage ? { stream_options: { include_usage: true } } : {}),
          ...(tools ? { tools: specs } : {}),
        },
        { signal: attempt.signal },
      );
      for await (const chunk of stream) {
        if (chunk.model) usedModel = chunk.model;
        if (chunk.usage) usage = readUsage(chunk.usage) ?? usage;
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) {
          // Only real content counts as progress: some gateways send empty keep-alive chunks while queued.
          progress();
          if (!text && separate) yield { type: "text", text: "\n\n" };
          text += delta.content;
          yield { type: "text", text: delta.content };
        }
        for (const tc of delta?.tool_calls ?? []) {
          progress();
          const { index, id, function: fn, type: _type, ...extra } = tc as typeof tc & Record<string, unknown>;
          const call = (calls[index ?? 0] ??= { id: "", name: "", arguments: "", extra: {} });
          if (id) call.id = id;
          if (fn?.name) call.name = call.name && !call.name.endsWith(fn.name) ? call.name + fn.name : fn.name;
          if (fn?.arguments) call.arguments += fn.arguments;
          Object.assign(call.extra, extra);
        }
      }
    } catch (err) {
      if (signal.aborted) throw err;
      const { message, fatal } = attempt.signal.aborted
        ? { message: m().noAnswerInTime, fatal: false }
        : describe(err, p);
      // Half an answer already shown, or a bad key: trying again would not help.
      if (text || fatal) throw new ProviderError(friendlyError(message));
      if (askUsage && /stream_options|include_usage/i.test(message)) {
        NO_USAGE.add(p.baseUrl);
        queue.splice(i + 1, 0, { model, tools });
        continue;
      }
      if (tools && /tool|function/i.test(message)) queue.splice(i + 1, 0, { model, tools: false });
      failures.push(`${model}: ${message.slice(0, 160)}`);
      continue;
    } finally {
      clearTimeout(idle);
      signal.removeEventListener("abort", onAbort);
    }

    const realCalls = calls.filter(Boolean).map((c, n) => ({ ...c, id: c.id || `call_${n}` }));
    if (!text && realCalls.length === 0) {
      failures.push(`${model}: empty answer`);
      continue;
    }
    return { text, calls: realCalls, model: usedModel, usage };
  }

  throw new ProviderError(`${m().noModelAnswered}\n${[...new Set(failures)].map((f) => `- ${f}`).join("\n")}`);
}

async function runTool(
  call: ToolCall,
  _req: ChatRequest,
): Promise<{ tool: Tool | undefined; args: Record<string, unknown>; result?: string }> {
  const tool = allTools().find((t) => t.name === call.name);
  if (!tool) return { tool, args: {}, result: `Unknown tool "${call.name}".` };
  try {
    return { tool, args: JSON.parse(call.arguments || "{}") as Record<string, unknown> };
  } catch {
    return { tool, args: {}, result: `Invalid JSON arguments: ${call.arguments.slice(0, 200)}` };
  }
}

export async function* chatOpenAICompatible(p: OpenAICompatibleProvider, req: ChatRequest): AsyncGenerator<ChatEvent> {
  const api = client(p);
  const sessionId = req.sessionId ?? randomUUID();
  const history = req.sessionId ? loadHistory(sessionId) : [];
  const messages: Message[] = [
    { role: "system", content: req.system },
    ...history,
    { role: "user", content: req.text },
  ];
  // Tools the user turned off in Settings → Permissions are not even shown to the model.
  const specs =
    p.tools === false
      ? []
      : toolSpecs().filter((s) => s.type !== "function" || permissionOf(s.function.name, req.permissions) !== "deny");
  const ctx = { confirm: req.confirm, signal: req.signal };

  let models = plan(p);
  let reply = "";
  let usedModel = p.model;
  let usage: ReplyUsage | undefined;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    // Stopped (the Stop button, or the user talking over it) while a tool ran: no new round.
    if (req.signal.aborted) break;
    const turn: Turn = yield* streamTurn(api, p, messages, models, specs, reply.length > 0, req.signal);
    usedModel = turn.model;
    usage = addUsage(usage, turn.usage);
    if (turn.text) reply += (reply ? "\n\n" : "") + turn.text;
    if (turn.calls.length === 0) break;
    // Stick with the model that answered for the rest of this message.
    models = [turn.model, ...models.filter((m) => m !== turn.model)];

    messages.push({
      role: "assistant",
      content: turn.text || null,
      tool_calls: turn.calls.map((c) => ({
        id: c.id,
        type: "function" as const,
        function: { name: c.name, arguments: c.arguments || "{}" },
        ...c.extra,
      })),
    });

    for (const call of turn.calls) {
      const parsed = await runTool(call, req);
      let result = parsed.result;
      if (result === undefined && parsed.tool) {
        const tool = parsed.tool;
        const detail = auditDetail(parsed.args);
        const log = (outcome: "done" | "refused" | "denied" | "error") =>
          logAction({ tool: tool.name, group: groupOf(tool.name), detail, outcome });
        const level = permissionOf(tool.name, req.permissions);
        if (level === "deny") {
          result = `NOT RUN: the user turned off this kind of action in Settings → Permissions. Tell the user plainly; do not try another way.`;
          log("denied");
        } else if (
          level === "ask" &&
          !(await ctx.confirm(tool.label(parsed.args), tool.confirmDetail?.(parsed.args) || detail || tool.name))
        ) {
          result = "NOT RUN: the user refused. Tell the user plainly that you did not do it.";
          log("refused");
        } else {
          // Track refusals inside the tool too (a risky click, a PowerShell command).
          let refused = false;
          const shown: { jpeg: string; caption: string }[] = [];
          const toolCtx = {
            ...ctx,
            show: (jpeg: string, caption: string) => shown.push({ jpeg, caption }),
            confirm: async (title: string, d: string) => {
              const ok = await ctx.confirm(title, d);
              if (!ok) refused = true;
              return ok;
            },
          };
          yield { type: "tool", name: tool.label(parsed.args), ran: true };
          let failed = false;
          result = await tool.run(parsed.args, toolCtx).catch((err: unknown) => {
            failed = true;
            return `Error: ${err instanceof Error ? err.message : String(err)}`;
          });
          log(failed ? "error" : refused ? "refused" : "done");
          for (const s of shown) yield { type: "image", ...s };
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: truncate(result ?? "") });
    }

    if (round === MAX_ROUNDS - 1 && !reply) reply = m().stepLimit;
  }

  if (!reply.trim()) throw new ProviderError(m().toolsNoAnswer);
  saveHistory(sessionId, [...history, { role: "user", content: req.text }, { role: "assistant", content: reply }]);
  yield { type: "done", sessionId, model: usedModel, ...(usage ? { usage } : {}) };
}
