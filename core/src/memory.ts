// The assistant's long-term memory: short facts that stay true between chats (who the user is, how they
// like things done, decisions on a project) and reminders ("fakkarni ghda nsift l facture").
// Stored on this PC only, in %APPDATA%/Hudly/memory.json, and put in every system prompt so
// the assistant uses it without being asked. The user sees and deletes items in Settings → Memory.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoryItem, MemoryKind } from "../../shared/protocol.ts";
import { DATA_DIR } from "./paths.ts";

const FILE = join(DATA_DIR, "memory.json");
export const KINDS: MemoryKind[] = ["about", "preference", "project", "decision", "reminder"];
const MAX_TEXT = 300;
/** Items written into the prompt; older ones stay searchable with recall. */
const PROMPT_ITEMS = 60;

function load(): MemoryItem[] {
  if (!existsSync(FILE)) return [];
  try {
    return (JSON.parse(readFileSync(FILE, "utf8")) as { items: MemoryItem[] }).items ?? [];
  } catch {
    return [];
  }
}

function save(items: MemoryItem[]): void {
  mkdirSync(DATA_DIR, { recursive: true });
  // Write then rename, so a crash mid-write never leaves a broken memory file.
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify({ items }, null, 2) + "\n");
  renameSync(tmp, FILE);
  for (const fn of listeners) fn(items);
}

const listeners: ((items: MemoryItem[]) => void)[] = [];
/** Called after every change (the core sends the new list to the UI). */
export function onMemoryChange(fn: (items: MemoryItem[]) => void): void {
  listeners.push(fn);
}

export function listMemory(): MemoryItem[] {
  return load();
}

/** Keys, tokens and passwords never go into memory: it is sent to the AI in every prompt. */
// Any mention of a password or key is refused too, not only the value: a note like "the server
// password" would make the model tell the user it stored the password.
const SECRET =
  /(sk-[\w-]{10,}|ghp_\w{20,}|AKIA[0-9A-Z]{12,}|eyJ[\w-]{20,}\.|-----BEGIN|\b(passwords?|passwd|mot de passe|mdp|api[ _-]?keys?|access tokens?|secret keys?|private keys?)\b|كلمة السر|كلمة المرور)/i;
const SECRET_REFUSED =
  "NOT SAVED: passwords and keys are never kept in memory (it is sent to the AI with every message). Tell the user plainly that you did not save it and suggest a password manager.";

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The prompt asks for local time, but models often add "Z" or an offset anyway. The user means
 * their wall clock ("ghda f 10"), so the zone part is dropped and the time read as local.
 */
export function parseLocal(raw: string): number {
  const wall = raw.trim().replace(/(\d{2}:\d{2}(:\d{2}(\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})$/i, "$1");
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(wall) ? `${wall}T09:00` : wall);
}

export function remember(input: { text: string; kind?: string; project?: string; due?: string }): {
  item: MemoryItem;
  updated: boolean;
} {
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (!text) throw new Error("Nothing to remember.");
  if (SECRET.test(text)) throw new Error(SECRET_REFUSED);
  const kind: MemoryKind = KINDS.includes(input.kind as MemoryKind)
    ? (input.kind as MemoryKind)
    : input.due
      ? "reminder"
      : "about";
  let due: string | undefined;
  if (input.due) {
    const t = parseLocal(input.due);
    if (Number.isNaN(t)) throw new Error(`"${input.due}" is not a date. Use ISO, e.g. 2026-12-06T10:00.`);
    due = new Date(t).toISOString();
  }
  const items = load();
  // Same text again: refresh it instead of keeping two copies.
  const same = items.find((m) => norm(m.text) === norm(text));
  if (same) {
    Object.assign(same, {
      kind,
      project: input.project || same.project,
      due: due ?? same.due,
      updated: new Date().toISOString(),
    });
    save(items);
    return { item: same, updated: true };
  }
  const item: MemoryItem = {
    id: randomUUID().slice(0, 8),
    text,
    kind,
    ...(input.project ? { project: input.project } : {}),
    ...(due ? { due } : {}),
    created: new Date().toISOString(),
  };
  save([...items, item]);
  return { item, updated: false };
}

/** Changes the text or due date of an item (e.g. a preference that changed). */
export function updateMemory(id: string, patch: { text?: string; due?: string | null }): MemoryItem {
  const items = load();
  const item = items.find((m) => m.id === id);
  if (!item) throw new Error(`No memory with id ${id}.`);
  if (patch.text !== undefined) {
    const text = patch.text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    if (!text) throw new Error("Empty text.");
    if (SECRET.test(text)) throw new Error(SECRET_REFUSED);
    item.text = text;
  }
  if (patch.due === null) delete item.due;
  else if (patch.due !== undefined) {
    const t = parseLocal(patch.due);
    if (Number.isNaN(t)) throw new Error(`"${patch.due}" is not a date.`);
    item.due = new Date(t).toISOString();
  }
  item.updated = new Date().toISOString();
  save(items);
  return item;
}

export function forget(id: string): MemoryItem {
  const items = load();
  const item = items.find((m) => m.id === id);
  if (!item) throw new Error(`No memory with id ${id}.`);
  save(items.filter((m) => m.id !== id));
  return item;
}

export function forgetAll(): number {
  const n = load().length;
  save([]);
  return n;
}

/** Items whose words match the query best (all items when the query is empty). */
export function recall(query: string, limit = 30): MemoryItem[] {
  const items = load();
  const words = norm(query)
    .split(" ")
    .filter((w) => w.length > 1);
  if (!words.length) return items.slice(-limit);
  return items
    .map((m) => {
      const hay = norm(`${m.text} ${m.project ?? ""} ${m.kind}`);
      return { m, score: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.m);
}

const local = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export function memoryLine(m: MemoryItem): string {
  return `[${m.id}] (${m.kind}${m.project ? `, ${m.project}` : ""}${m.due ? `, due ${local(m.due)}` : ""}) ${m.text}`;
}

/** Reminders due now or earlier. */
export function dueReminders(now = Date.now()): MemoryItem[] {
  return load().filter((m) => m.due && Date.parse(m.due) <= now);
}

/** The memory part of the system prompt. */
export function memoryForPrompt(): string {
  const items = load();
  if (!items.length) return "Nothing saved yet.";
  // Reminders always; then the newest facts up to the cap.
  const reminders = items.filter((m) => m.due);
  const facts = items.filter((m) => !m.due);
  const shown = facts.slice(-Math.max(0, PROMPT_ITEMS - reminders.length));
  const lines = [...shown, ...reminders].map(memoryLine);
  if (shown.length < facts.length)
    lines.push(`(${facts.length - shown.length} older items not shown: use recall to search them.)`);
  const due = dueReminders();
  if (due.length) lines.push(`DUE NOW: ${due.map((m) => `[${m.id}] ${m.text}`).join("; ")}`);
  return lines.join("\n");
}
