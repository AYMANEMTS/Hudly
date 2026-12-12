// Screen vision: "what is this error?" The assistant takes a picture of the window the user is
// looking at (or the whole screen) and asks the vision model about it. Asks first by default
// (permission group "screen"): a screenshot can show anything, and it goes to the AI.

import { loadConfig } from "../config.ts";
import { m } from "../messages.ts";
import { capture } from "../screen.ts";
import { lookAt, seeSettings } from "../vision.ts";
import type { Tool } from "./pc.ts";

const targetLabel = (a: Record<string, unknown>) =>
  a.target === "screen" ? m().tools.screenAll : a.window ? String(a.window) : m().tools.screenWindow;

export const SCREEN_TOOLS: Tool[] = [
  {
    name: "screen_look",
    description:
      "See what is on the user's screen: an error, a dialog, a page, a chart, code. Use it when the user talks about something on their screen " +
      '("what is this error?", "what does this say?", "chof had l\'erreur", "explique ce message") instead of asking them to copy it. ' +
      "By default it looks at the window the user was looking at (the top window behind the assistant); target screen takes the whole screen. " +
      "Returns what a vision model sees, with the important text copied exactly. Look again if the screen may have changed.",
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description:
            "What to look for, in English, with the context of the chat (e.g. 'the error in the terminal and its cause')",
        },
        target: { type: "string", enum: ["window", "screen"], description: "Default window" },
        window: {
          type: "string",
          description: "A window number, title or app from desktop_windows, when not the top one",
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
    label: (a) => m().tools.screenLook(targetLabel(a)),
    async run(args, ctx) {
      const see = seeSettings(loadConfig());
      if (!see) return `${m().seeOff} Tell the user.`;
      const shot = await capture(args.target === "screen" ? "screen" : "window", String(args.window ?? ""));
      ctx.show?.(shot.jpeg, shot.what);
      const seen = await lookAt(see, shot.jpeg, String(args.question ?? ""), shot.what, ctx.signal);
      return `Screenshot of ${shot.what}. The vision model sees:\n${seen}`;
    },
  },
];
