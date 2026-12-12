// Desktop control: the assistant uses any Windows app like the user does. It reads a window as text
// plus numbered elements (through Windows UI Automation, like a screen reader), then clicks,
// types or presses keys. No screenshots: this works with models that can't see images.

import { desktop, ps } from "../desktop/desktop.ts";
import type { Tool, ToolContext } from "./pc.ts";
import { m } from "../messages.ts";

/** Clicks on these need the user's OK: they spend money, send, delete, close or uninstall things. */
const RISKY =
  /\b(buy|pay|purchase|order|checkout|send|submit|delete|remove|publish|post|transfer|subscribe|sign up|uninstall|format (the )?disk|erase|reset|don'?t save|discard|acheter|payer|commander|envoyer|supprimer|publier|valider|désinstaller|effacer|ne pas enregistrer)\b/i;

/** Key presses that can lose work or delete files. */
const RISKY_KEYS = /(^|\s)(alt\+f4|shift\+(delete|del)|delete|del)(\s|$)/i;

const SENDKEYS_NAMES: Record<string, string> = {
  enter: "{ENTER}",
  return: "{ENTER}",
  esc: "{ESC}",
  escape: "{ESC}",
  tab: "{TAB}",
  backspace: "{BACKSPACE}",
  delete: "{DELETE}",
  del: "{DELETE}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pagedown: "{PGDN}",
  space: " ",
  insert: "{INSERT}",
};

/** "ctrl+shift+s enter" → SendKeys syntax "^+s{ENTER}". */
export function toSendKeys(keys: string): string {
  return keys
    .trim()
    .split(/\s+/)
    .map((combo) => {
      const parts = combo.toLowerCase().split("+").filter(Boolean);
      const key = parts.pop() ?? "";
      const mods = parts.map((m) => ({ ctrl: "^", control: "^", shift: "+", alt: "%" })[m] ?? "").join("");
      const named = SENDKEYS_NAMES[key] ?? (/^f([1-9]|1[0-6])$/.test(key) ? `{${key.toUpperCase()}}` : null);
      const base =
        named ?? (key.length === 1 ? key.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`) : `{${key.toUpperCase()}}`);
      return mods + base;
    })
    .join("");
}

/** After an action, show the window again so the model sees what changed. */
async function after(result: string): Promise<string> {
  if (result.startsWith("Error") || result.startsWith("PASSWORD")) return result;
  const view = await desktop("[Hudly]::Read('')").catch((e: unknown) => `Error: ${e instanceof Error ? e.message : e}`);
  if (view.startsWith("Error"))
    return `${result}\nThe window changed or closed. Call desktop_windows to see what is open now.`;
  return `${result}\n\n${view}`;
}

async function confirmElement(ctx: ToolContext, id: number, what: string): Promise<{ ok: boolean; info?: string }> {
  const raw = await desktop(`[Hudly]::Describe(${id})`);
  if (raw.startsWith("Error")) return { ok: false, info: raw };
  const [, name, isPassword] = raw.split("|");
  if (isPassword === "True")
    return { ok: false, info: "PASSWORD FIELD: The assistant never types passwords. Ask the user to type it." };
  if (what === "click" && RISKY.test(name) && !(await ctx.confirm("Bghit nclicki f had l app", `"${name}"`))) {
    return { ok: false, info: "NOT CLICKED: the user refused. Tell the user plainly that you did not click it." };
  }
  return { ok: true };
}

export const DESKTOP_TOOLS: Tool[] = [
  {
    name: "desktop_windows",
    description:
      "List the open windows on the PC, numbered. Use the number (or part of the title / app name) with desktop_read and desktop_focus.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.desktopWindows,
    async run() {
      return desktop("[Hudly]::ListWindows()");
    },
  },
  {
    name: "desktop_read",
    description:
      "Read a window of any Windows app: its text plus numbered buttons, fields, menus, list items... " +
      "Give the window number from desktop_windows or part of its title/app name; empty = the window used last (or the top one). " +
      "For web pages prefer the browser_* tools.",
    parameters: {
      type: "object",
      properties: {
        window: { type: "string", description: "Window number, or text from its title or app name, e.g. 'notepad'" },
      },
      additionalProperties: false,
    },
    label: (a) => m().tools.desktopRead(a.window ? String(a.window) : undefined),
    async run(args) {
      return desktop(`[Hudly]::Read(${ps(args.window)})`);
    },
  },
  {
    name: "desktop_focus",
    description: "Bring a window to the front (restores it if minimized). Then read it with desktop_read.",
    parameters: {
      type: "object",
      properties: { window: { type: "string", description: "Window number or text from its title / app name" } },
      required: ["window"],
      additionalProperties: false,
    },
    label: (a) => m().tools.desktopFocus(String(a.window)),
    async run(args) {
      return after(await desktop(`[Hudly]::FocusWindow(${ps(args.window)})`));
    },
  },
  {
    name: "desktop_click",
    description:
      "Click element [id] from the last desktop_read (right=true for a right-click menu, double=true to double-click). " +
      "Clicks that delete, send, pay, uninstall or discard ask the user first. Returns the window after the click.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer" },
        right: { type: "boolean" },
        double: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    label: (a) => m().tools.desktopClick(String(a.id)),
    async run(args, ctx) {
      const id = Number(args.id);
      const check = await confirmElement(ctx, id, "click");
      if (!check.ok) return check.info ?? "Not clicked.";
      return after(await desktop(`[Hudly]::Click(${id}, $${!!args.right}, $${!!args.double})`));
    },
  },
  {
    name: "desktop_type",
    description:
      "Type text into field [id] from the last desktop_read. By default it ADDS the text at the end and keeps what is there; " +
      "To add it on a new line, start the text with \\n. " +
      "clear=true replaces the whole content (use it for search boxes and short fields, never to edit a document). " +
      "Always give the id when the window lists the field; only omit it for apps that show no elements (then it types at the end of the focused field). " +
      "submit=true presses Enter after. Never types passwords.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer", description: "Field number; omit to type at the current focus" },
        text: { type: "string" },
        clear: { type: "boolean", description: "Replace the field's whole content (default false: add at the end)" },
        submit: { type: "boolean", description: "Press Enter after typing" },
      },
      required: ["text"],
      additionalProperties: false,
    },
    label: (a) => m().tools.desktopType(a.id ? String(a.id) : undefined),
    async run(args, ctx) {
      const id = Number(args.id ?? 0);
      if (id > 0) {
        const check = await confirmElement(ctx, id, "type");
        if (!check.ok) return check.info ?? "Not typed.";
      }
      if (args.submit && !(await ctx.confirm("Bghit nkteb w nclicki Enter", String(args.text ?? "")))) {
        return "NOT SENT: the user refused. Tell the user nothing was typed or sent.";
      }
      return after(
        await desktop(`[Hudly]::TypeText(${id}, ${ps(args.text)}, $${args.clear === true},$${!!args.submit})`),
      );
    },
  },
  {
    name: "desktop_keys",
    description:
      "Press keys in the current window: shortcuts like 'ctrl+s', 'ctrl+shift+n', 'alt+tab', 'enter', 'escape', 'f5', 'pagedown', " +
      "several separated by spaces ('ctrl+a ctrl+c'). Alt+F4 and Delete ask the user first.",
    parameters: {
      type: "object",
      properties: { keys: { type: "string" } },
      required: ["keys"],
      additionalProperties: false,
    },
    label: (a) => m().tools.desktopKeys(String(a.keys)),
    async run(args, ctx) {
      const keys = String(args.keys ?? "");
      if (RISKY_KEYS.test(keys) && !(await ctx.confirm("Bghit nbrek 3la had l keys", keys))) {
        return "NOT PRESSED: the user refused. Tell the user plainly.";
      }
      return after(await desktop(`[Hudly]::Keys(${ps(toSendKeys(keys))})`));
    },
  },
];
