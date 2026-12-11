import { homedir } from "node:os";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeAgentProvider } from "../config.ts";
import { type ChatEvent, type ChatRequest, friendlyError, ProviderError } from "./types.ts";

const READ_ONLY_TOOLS = ["WebSearch", "WebFetch", "Read", "Glob", "Grep"];

export async function* chatClaudeAgent(p: ClaudeAgentProvider, req: ChatRequest): AsyncGenerator<ChatEvent> {
  const tools = p.tools ?? READ_ONLY_TOOLS;
  const abortController = new AbortController();
  req.signal.addEventListener("abort", () => abortController.abort(), { once: true });

  const stream = query({
    prompt: req.text,
    options: {
      model: p.model,
      effort: p.effort ?? "medium",
      systemPrompt: req.system,
      includePartialMessages: true,
      resume: req.sessionId ?? undefined,
      // Only the listed tools exist; anything else is denied without asking.
      tools,
      allowedTools: tools,
      permissionMode: "dontAsk",
      settingSources: [],
      cwd: homedir(),
      abortController,
      env: {
        ...process.env,
        ...(p.apiKeyEnv && process.env[p.apiKeyEnv] ? { ANTHROPIC_API_KEY: process.env[p.apiKeyEnv] } : {}),
        CLAUDE_AGENT_SDK_CLIENT_APP: "hudly/0.1.0",
      },
    },
  });

  let wroteText = false;
  try {
    for await (const msg of stream) {
      if (msg.type === "stream_event" && msg.parent_tool_use_id === null) {
        const ev = msg.event;
        if (ev.type === "message_start" && wroteText) {
          yield { type: "text", text: "\n\n" };
        } else if (ev.type === "content_block_start") {
          const block = ev.content_block;
          if (block.type === "tool_use" || block.type === "server_tool_use") yield { type: "tool", name: block.name };
        } else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
          wroteText = true;
          yield { type: "text", text: ev.delta.text };
        }
      } else if (msg.type === "result") {
        if (msg.subtype !== "success") throw new ProviderError(`Stopped (${msg.subtype}).`);
        // Failed turns (auth, billing...) still arrive as subtype "success".
        if (msg.is_error) throw new ProviderError(friendlyError(msg.result));
        yield { type: "done", sessionId: msg.session_id, model: p.model };
        return;
      }
    }
  } catch (err) {
    if (err instanceof ProviderError || req.signal.aborted) throw err;
    throw new ProviderError(friendlyError(err instanceof Error ? err.message : String(err)));
  }
}
