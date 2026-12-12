import type { Permissions, ReplyUsage } from "../../../shared/protocol.ts";
import { m } from "../messages.ts";

export type ChatEvent =
  | { type: "text"; text: string }
  /** Status line. `ran` marks a PC tool that actually ran (so the turn must not be replayed elsewhere). */
  | { type: "tool"; name: string; ran?: boolean }
  /** A picture a tool looked at (screen vision), for the chat thumbnail. */
  | { type: "image"; jpeg: string; caption: string }
  /** usage is missing when the provider did not report token counts. */
  | { type: "done"; sessionId: string; model: string; usage?: ReplyUsage };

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
    return m().keyRefused;
  }
  return text;
}
