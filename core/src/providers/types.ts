import type { Permissions } from "../../../shared/protocol.ts";

export type ChatEvent =
  | { type: "text"; text: string }
  /** Status line. `ran` marks a PC tool that actually ran (so the turn must not be replayed elsewhere). */
  | { type: "tool"; name: string; ran?: boolean }
  | { type: "done"; sessionId: string; model: string };

export interface ChatRequest {
  text: string;
  /** The provider's own session id (without the "provider:" prefix), or null for a new chat. */
  sessionId: string | null;
  system: string;
  signal: AbortSignal;
  /** Asks the user to approve an action in the chat. */
  confirm(title: string, detail: string): Promise<boolean>;
  /** Settings → Permissions, read for this message. */
  permissions: Permissions;
}

/** Thrown with a message that is fine to show in the chat. */
export class ProviderError extends Error {}

export function friendlyError(text: string): string {
  if (/not logged in|\/login|invalid.*api.?key|incorrect api key|unauthorized|\b401\b/i.test(text)) {
    return "The API key was refused. Check it in Settings → AI.";
  }
  return text;
}
