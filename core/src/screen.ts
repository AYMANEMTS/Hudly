// Screen vision, part 1: a picture of a window or of the screen, taken by the desktop helper.
// The picture stays in memory: it goes to the vision model and to the chat thumbnail, never to disk.

import { desktop, ps } from "./desktop/desktop.ts";

export interface Shot {
  /** What was captured, e.g. "Code - App.tsx (1600x900)". */
  what: string;
  /** JPEG, base64. */
  jpeg: string;
}

/** Longest side of the picture sent to the model: sharp enough to read text, small enough to be cheap. */
export const MAX_SIDE = 1600;

/** `window`: a number, title or app from desktop_windows; empty = the window the user is looking at. */
export async function capture(target: "window" | "screen", window = ""): Promise<Shot> {
  const which = target === "screen" ? "screen" : window.trim();
  const out = await desktop(`[Hudly]::Capture(${ps(which)}, ${MAX_SIDE})`);
  if (!out.startsWith("OK ")) throw new Error(out.replace(/^Error:\s*/, ""));
  const nl = out.indexOf("\n");
  return { what: out.slice(3, nl).trim(), jpeg: out.slice(nl + 1).trim() };
}
