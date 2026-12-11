// Chat history on disk: one JSON file per session in DATA_DIR/sessions, written by the
// openai-compatible provider. This module lists, searches, opens and deletes them for the UI.

import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { SessionMessage, SessionSummary } from "../../shared/protocol.ts";
import { DATA_DIR } from "./paths.ts";

export const SESSIONS_DIR = join(DATA_DIR, "sessions");

/** Session ids are UUIDs; anything else could point outside the folder. */
const SAFE_ID = /^[\w-]{1,80}$/;

const fileOf = (id: string) => (SAFE_ID.test(id) ? join(SESSIONS_DIR, `${id}.json`) : null);

/** Text of a stored message: a string, or the text parts of a content array. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((p) => (p && typeof p === "object" && "text" in p && typeof p.text === "string" ? p.text : ""))
      .join("");
  return "";
}

/** Only what the user sees: user and assistant text, no tool calls or results. */
function readMessages(file: string): SessionMessage[] {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { role?: string; content?: unknown }[];
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role as "user" | "assistant", text: textOf(m.content).trim() }))
      .filter((m) => m.text);
  } catch {
    return []; // a half-written or corrupt file is skipped, not fatal
  }
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** Newest first. With a query, only sessions where every word appears somewhere in the chat. */
export function listSessions(query = "", limit = 100): SessionSummary[] {
  if (!existsSync(SESSIONS_DIR)) return [];
  const words = fold(query).split(/\s+/).filter(Boolean);
  const files = readdirSync(SESSIONS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const file = join(SESSIONS_DIR, f);
      return { id: f.slice(0, -5), file, at: statSync(file).mtimeMs };
    })
    .sort((a, b) => b.at - a.at);

  const out: SessionSummary[] = [];
  for (const { id, file, at } of files) {
    const messages = readMessages(file);
    if (!messages.length) continue;
    if (words.length) {
      const all = fold(messages.map((m) => m.text).join("\n"));
      if (!words.every((w) => all.includes(w))) continue;
    }
    const firstUser = messages.find((m) => m.role === "user")?.text ?? messages[0].text;
    const lastAnswer = [...messages].reverse().find((m) => m.role === "assistant")?.text ?? "";
    out.push({
      id,
      title: clip(firstUser, 80),
      preview: clip(lastAnswer, 120),
      count: messages.length,
      updatedAt: new Date(at).toISOString(),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function loadSession(id: string): SessionMessage[] | null {
  const file = fileOf(id);
  return file && existsSync(file) ? readMessages(file) : null;
}

export function deleteSession(id: string): boolean {
  const file = fileOf(id);
  if (!file || !existsSync(file)) return false;
  unlinkSync(file);
  return true;
}
