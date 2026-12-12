// Browser control: the assistant drives a real Chromium browser (Chrome, Edge or Brave, whichever is
// installed) through Playwright. It has its own profile folder, so the user logs into a site
// once and stays logged in, without touching their everyday browser profile.
//
// The model never sees pixels: each page is read as text plus a numbered list of the things
// you can click or type into ("[12] button "Sign in""). It acts by number.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { DATA_DIR } from "../config.ts";
import type { Tool, ToolContext } from "./pc.ts";
import { m } from "../messages.ts";

const PROFILE_DIR = join(DATA_DIR, "browser");
const MAX_ELEMENTS = 120;
const MAX_TEXT = 3500;

/** Clicks on these need the user's OK: they can spend money, send or delete things. */
const RISKY =
  /\b(buy|pay|purchase|order|checkout|send|submit|delete|remove|publish|post|transfer|subscribe|confirm|sign up|acheter|payer|commander|envoyer|supprimer|publier|valider|confirmer|s'inscrire)\b/i;

function findBrowser(): string | undefined {
  const local = process.env.LOCALAPPDATA ?? "";
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const candidates = [
    process.env.HUDLY_BROWSER,
    join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  ];
  return candidates.find((p): p is string => !!p && existsSync(p));
}

let context: BrowserContext | null = null;
let current: Page | null = null;

async function browser(): Promise<BrowserContext> {
  if (context) return context;
  const executablePath = findBrowser();
  if (!executablePath)
    throw new Error("No Chrome, Edge or Brave found on this PC. Install one, or set HUDLY_BROWSER in core/.env.");
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath,
    headless: false,
    viewport: null, // use the real window size
    args: ["--start-maximized", "--no-first-run", "--no-default-browser-check"],
  });
  ctx.on("close", () => {
    context = null;
    current = null;
  });
  // Links that open a new tab: follow them.
  ctx.on("page", (p) => {
    current = p;
    p.on("close", () => {
      if (current === p) current = ctx.pages()[ctx.pages().length - 1] ?? null;
    });
  });
  context = ctx;
  return ctx;
}

async function page(): Promise<Page> {
  const ctx = await browser();
  if (current && !current.isClosed()) return current;
  current = ctx.pages()[0] ?? (await ctx.newPage());
  return current;
}

async function settle(p: Page): Promise<void> {
  await p.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(600);
}

/** Runs in the page: numbers the visible interactive elements and returns them with the page text. */
function snapshotInPage(limits: { maxElements: number; maxText: number }) {
  for (const el of document.querySelectorAll("[data-hudly-id]")) el.removeAttribute("data-hudly-id");
  const selector =
    "a[href], button, input:not([type=hidden]), textarea, select, summary, [contenteditable=''], [contenteditable=true], " +
    "[role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=radio], [role=option], [role=switch], [role=textbox], [role=combobox]";
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  };
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const all = [...document.querySelectorAll(selector)].filter(visible);
  // Things on screen first, then the rest of the page.
  const onScreen = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight;
  };
  all.sort((a, b) => Number(onScreen(b)) - Number(onScreen(a)));
  const lines: string[] = [];
  all.slice(0, limits.maxElements).forEach((el, i) => {
    const id = String(i + 1);
    el.setAttribute("data-hudly-id", id);
    const tag = el.tagName.toLowerCase();
    const input = el as HTMLInputElement;
    const role =
      el.getAttribute("role") ?? (tag === "a" ? "link" : tag === "input" ? `input ${input.type || "text"}` : tag);
    const name = clean(
      el.getAttribute("aria-label") ||
        (el as HTMLElement).innerText ||
        input.placeholder ||
        el.getAttribute("title") ||
        el.getAttribute("alt") ||
        input.name,
    );
    const value =
      tag === "input" || tag === "textarea"
        ? clean(input.type === "password" ? (input.value ? "•••" : "") : input.value)
        : "";
    const checked =
      input.type === "checkbox" || input.type === "radio" ? (input.checked ? " [checked]" : " [unchecked]") : "";
    lines.push(`[${id}] ${role} "${name}"${value ? ` = "${value}"` : ""}${checked}`);
  });
  const text = (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim();
  return {
    title: document.title,
    url: location.href,
    elements: lines.join("\n"),
    more: Math.max(0, all.length - limits.maxElements),
    text: text.length > limits.maxText ? `${text.slice(0, limits.maxText)}\n… (page text cut)` : text,
  };
}

async function snapshot(p: Page): Promise<string> {
  const s = await p.evaluate(snapshotInPage, { maxElements: MAX_ELEMENTS, maxText: MAX_TEXT });
  return [
    `Page: ${s.title}`,
    `URL: ${s.url}`,
    ``,
    `Text:`,
    s.text || "(no text)",
    ``,
    `Elements (use the number with browser_click / browser_type):`,
    s.elements || "(none)",
    s.more ? `… ${s.more} more below. Use browser_press PageDown, then browser_read.` : "",
  ].join("\n");
}

/** Short description of element #id, for confirmations and risk checks. */
async function describe(p: Page, id: string): Promise<{ name: string; tag: string; type: string } | null> {
  const el = p.locator(`[data-hudly-id="${id}"]`);
  if ((await el.count()) === 0) return null;
  return el.evaluate((node) => {
    const n = node as HTMLInputElement;
    const label = (n.getAttribute("aria-label") || n.innerText || n.value || n.placeholder || n.title || "")
      .replace(/\s+/g, " ")
      .trim();
    return { name: label.slice(0, 80), tag: n.tagName.toLowerCase(), type: (n.type || "").toLowerCase() };
  });
}

const missing = (id: unknown) => `There is no element [${id}] on the page now. Call browser_read to get fresh numbers.`;

function toUrl(raw: string): string {
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

async function confirmRisky(ctx: ToolContext, p: Page, what: string, name: string): Promise<boolean> {
  return ctx.confirm(`${what} f ${new URL(p.url()).hostname}`, name);
}

export const BROWSER_TOOLS: Tool[] = [
  {
    name: "browser_open",
    description:
      "Open a web page in the browser the assistant controls (a real, visible window; the user stays logged in between uses). " +
      "Give a URL, a domain, or search words (they go to Google). Returns the page text and its numbered elements.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL, domain (github.com) or search words" },
        new_tab: { type: "boolean", description: "Open in a new tab instead of the current one" },
      },
      required: ["url"],
      additionalProperties: false,
    },
    label: (a) => m().tools.browserOpen(String(a.url)),
    async run(args) {
      const ctx = await browser();
      if (args.new_tab) current = await ctx.newPage();
      const p = await page();
      await p.bringToFront();
      await p.goto(toUrl(String(args.url ?? "")), { waitUntil: "domcontentloaded", timeout: 30_000 });
      await settle(p);
      return snapshot(p);
    },
  },
  {
    name: "browser_read",
    description:
      "Read the current browser page again: text plus numbered elements. Use after the page changed or numbers are stale.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.browserRead,
    async run() {
      if (!context) return "The browser is not open. Use browser_open first.";
      return snapshot(await page());
    },
  },
  {
    name: "browser_click",
    description:
      "Click element [id] from the last browser_open / browser_read. Clicks that buy, pay, send, post or delete ask the user first. Returns the page after the click.",
    parameters: {
      type: "object",
      properties: { id: { type: "integer", description: "Element number, e.g. 12" } },
      required: ["id"],
      additionalProperties: false,
    },
    label: (a) => m().tools.browserClick(String(a.id)),
    async run(args, ctx) {
      if (!context) return "The browser is not open. Use browser_open first.";
      const p = await page();
      const id = String(args.id);
      const el = await describe(p, id);
      if (!el) return missing(id);
      if (RISKY.test(el.name) && !(await confirmRisky(ctx, p, "Bghit nclicki", `"${el.name}"`))) {
        return "NOT CLICKED: the user refused. Tell the user plainly that you did not click it. Do not try again unless they ask.";
      }
      await p.locator(`[data-hudly-id="${id}"]`).click({ timeout: 8000 });
      await settle(p);
      return snapshot(await page());
    },
  },
  {
    name: "browser_type",
    description:
      "Type text into input [id] (replaces what is there). Set submit=true to press Enter after. Never type passwords or card numbers: ask the user to type those.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer", description: "Element number of the input" },
        text: { type: "string" },
        submit: { type: "boolean", description: "Press Enter after typing" },
      },
      required: ["id", "text"],
      additionalProperties: false,
    },
    label: (a) => m().tools.browserType(String(a.id)),
    async run(args, ctx) {
      if (!context) return "The browser is not open. Use browser_open first.";
      const p = await page();
      const id = String(args.id);
      const el = await describe(p, id);
      if (!el) return missing(id);
      if (el.type === "password")
        return "This is a password field. The assistant never types passwords: ask the user to type it in the browser window.";
      const box = p.locator(`[data-hudly-id="${id}"]`);
      await box.fill(String(args.text ?? ""), { timeout: 8000 });
      if (!args.submit) return `Typed into [${id}]. Not submitted.`;
      // Enter in a message box usually sends the message: ask first.
      const sendsMessage = el.tag === "textarea" || el.tag === "div";
      if (sendsMessage && !(await confirmRisky(ctx, p, "Bghit nsifet had l message", String(args.text)))) {
        return "NOT SENT: the text is typed but the user refused to send it. Tell the user it was not sent.";
      }
      await box.press("Enter");
      await settle(p);
      return snapshot(await page());
    },
  },
  {
    name: "browser_press",
    description:
      "Press a key in the browser page: Enter, Escape, Tab, PageDown, PageUp, Home, End, ArrowDown... Returns the page after.",
    parameters: {
      type: "object",
      properties: { key: { type: "string", description: "Playwright key name, e.g. PageDown" } },
      required: ["key"],
      additionalProperties: false,
    },
    label: (a) => m().tools.browserPress(String(a.key)),
    async run(args) {
      if (!context) return "The browser is not open. Use browser_open first.";
      const p = await page();
      await p.keyboard.press(String(args.key ?? "PageDown"));
      await settle(p);
      return snapshot(await page());
    },
  },
  {
    name: "browser_back",
    description: "Go back to the previous page in the browser.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    label: () => m().tools.browserBack,
    async run() {
      if (!context) return "The browser is not open. Use browser_open first.";
      const p = await page();
      await p.goBack({ timeout: 15_000 }).catch(() => {});
      await settle(p);
      return snapshot(p);
    },
  },
  {
    name: "browser_tabs",
    description: "List the browser tabs, or switch to tab number `switch_to` (from the list).",
    parameters: {
      type: "object",
      properties: { switch_to: { type: "integer", description: "Tab number to switch to" } },
      additionalProperties: false,
    },
    label: (a) => (a.switch_to ? m().tools.browserTab(String(a.switch_to)) : m().tools.browserTabs),
    async run(args) {
      if (!context) return "The browser is not open. Use browser_open first.";
      const pages = context.pages();
      if (args.switch_to) {
        const target = pages[Number(args.switch_to) - 1];
        if (!target) return `No tab ${args.switch_to}. There are ${pages.length}.`;
        current = target;
        await target.bringToFront();
        return snapshot(target);
      }
      const rows = await Promise.all(
        pages.map(
          async (p, i) =>
            `${i + 1}. ${await p.title().catch(() => "?")} — ${p.url()}${p === current ? " (current)" : ""}`,
        ),
      );
      return rows.join("\n");
    },
  },
];
