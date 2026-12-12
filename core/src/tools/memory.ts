// Tools for the assistant's long-term memory (see ../memory.ts). Saving needs no confirmation: it only
// writes a short line on this PC, and the user can see and delete it in Settings → Memory.

import { forget, KINDS, memoryLine, recall, remember, updateMemory } from "../memory.ts";
import type { Tool } from "./pc.ts";
import { m } from "../messages.ts";

export const MEMORY_TOOLS: Tool[] = [
  {
    name: "remember",
    description:
      "Save one short fact for future chats: something about the user, how they like things done, a decision on a project, " +
      "or a reminder (with due). One fact per call, written as a full sentence that makes sense alone, in English. " +
      "Never save passwords, keys or tokens.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "e.g. 'Prefers pnpm over npm.' or 'Send the invoice to Acme.'" },
        kind: { type: "string", enum: KINDS, description: "about (the user), preference, project, decision, reminder" },
        project: { type: "string", description: "Project id when it is about one project" },
        due: { type: "string", description: "Reminders only: local date-time, ISO, e.g. 2026-12-06T10:00" },
      },
      required: ["text", "kind"],
      additionalProperties: false,
    },
    label: () => m().tools.remember,
    async run(args) {
      const { item, updated } = remember({
        text: String(args.text ?? ""),
        kind: args.kind ? String(args.kind) : undefined,
        project: args.project ? String(args.project) : undefined,
        due: args.due ? String(args.due) : undefined,
      });
      return `${updated ? "Updated" : "Saved"}: ${memoryLine(item)}`;
    },
  },
  {
    name: "update_memory",
    description:
      "Change a saved memory (by its [id]) when it is no longer exact, e.g. a preference changed or a reminder moved. Set due to empty to remove it.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        text: { type: "string" },
        due: { type: "string", description: "New ISO date-time, or empty to remove the due date" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    label: () => m().tools.updateMemory,
    async run(args) {
      const item = updateMemory(String(args.id), {
        text: args.text !== undefined ? String(args.text) : undefined,
        due: args.due === undefined ? undefined : String(args.due) || null,
      });
      return `Updated: ${memoryLine(item)}`;
    },
  },
  {
    name: "forget",
    description:
      "Delete a saved memory by its [id]: when the user asks to forget it, it is wrong, or a reminder is done.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    label: () => m().tools.forget,
    async run(args) {
      return `Deleted: ${forget(String(args.id)).text}`;
    },
  },
  {
    name: "recall",
    description:
      "Search everything saved in memory (the prompt only shows the newest items). Empty query lists the latest.",
    parameters: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
    label: () => m().tools.recall,
    async run(args) {
      const found = recall(String(args.query ?? ""));
      return found.length ? found.map(memoryLine).join("\n") : "Nothing saved matches.";
    },
  },
];
