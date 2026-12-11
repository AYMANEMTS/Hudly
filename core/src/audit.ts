// Activity log: every tool the assistant ran or tried, so the user can see what happened on the PC.
// One JSON line per action in DATA_DIR/audit.jsonl, kept local and trimmed to the newest entries.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditEntry } from "../../shared/protocol.ts";
import { DATA_DIR } from "./paths.ts";

const FILE = join(DATA_DIR, "audit.jsonl");
const KEEP = 2000;
const DETAIL_MAX = 160;

/** Arguments as one short line. Long text (a typed message, a file) is cut, not kept whole. */
export function auditDetail(args: Record<string, unknown>): string {
  const parts = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  const one = parts.join(", ").replace(/\s+/g, " ").trim();
  return one.length > DETAIL_MAX ? `${one.slice(0, DETAIL_MAX)}…` : one;
}

function read(): AuditEntry[] {
  if (!existsSync(FILE)) return [];
  const out: AuditEntry[] = [];
  for (const line of readFileSync(FILE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as AuditEntry);
    } catch {
      // A line cut by a crash: skip it.
    }
  }
  return out;
}

export function logAction(entry: Omit<AuditEntry, "at">): AuditEntry {
  mkdirSync(DATA_DIR, { recursive: true });
  const full: AuditEntry = { at: new Date().toISOString(), ...entry };
  appendFileSync(FILE, JSON.stringify(full) + "\n");
  return full;
}

/** Newest first. */
export function listAudit(limit = 200): AuditEntry[] {
  return read().reverse().slice(0, limit);
}

export function clearAudit(): void {
  if (existsSync(FILE)) writeFileSync(FILE, "");
}

/** Keeps the file small: called once at start. */
export function trimAudit(): void {
  const all = read();
  if (all.length > KEEP)
    writeFileSync(
      FILE,
      all
        .slice(-KEEP)
        .map((e) => JSON.stringify(e) + "\n")
        .join(""),
    );
}
