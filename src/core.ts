import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ClientMessage, ServerMessage } from "../shared/protocol";

export interface CoreInfo {
  port: number;
  token: string;
}

/** In the desktop app the Rust side owns the core process; in a plain browser (UI dev) use .env.local. */
export async function getCoreInfo(): Promise<CoreInfo> {
  if (isTauri()) return invoke<CoreInfo>("get_core");
  return {
    port: Number(import.meta.env.VITE_CORE_PORT ?? 4777),
    token: String(import.meta.env.VITE_CORE_TOKEN ?? ""),
  };
}

export function hideWindow(): void {
  if (isTauri()) void getCurrentWindow().hide();
}

/** Brings the window back (e.g. when the assistant needs an answer to a confirmation). */
export function showWindow(): void {
  if (!isTauri()) return;
  const w = getCurrentWindow();
  void w.show().then(() => w.setFocus());
}

/** Opens a link in the user's default browser (a new tab in browser-only dev). */
export function openLink(url: string): void {
  if (isTauri()) void openUrl(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

export const WINDOW_WIDTH = 520;

/** The window is only as tall as what it shows: a bar, or bar + chat. */
export function setWindowHeight(height: number): void {
  if (isTauri()) void getCurrentWindow().setSize(new LogicalSize(WINDOW_WIDTH, height));
}

/** Hold-to-talk events sent by the Rust side for the voice hotkey. */
export function onVoiceHotkey(handler: (action: "start" | "stop") => void): () => void {
  if (!isTauri()) return () => {};
  const unlisten = listen<"start" | "stop">("voice", (e) => handler(e.payload));
  return () => void unlisten.then((f) => f());
}

/** Selection hotkey: the window that was in front, whose selected text the core should copy. */
export function onSelectionHotkey(handler: (hwnd: number) => void): () => void {
  if (!isTauri()) {
    // Browser-only dev: no global hotkey, so tests fire this event with a window handle.
    const fire = (e: Event) => handler((e as CustomEvent<number>).detail);
    window.addEventListener("hudly:selection", fire);
    return () => window.removeEventListener("hudly:selection", fire);
  }
  const unlisten = listen<number>("selection", (e) => handler(e.payload));
  return () => void unlisten.then((f) => f());
}

type Status = "connecting" | "online" | "offline";

/** WebSocket to the core with automatic reconnect. */
export function connectCore(
  onMessage: (msg: ServerMessage) => void,
  onStatus: (status: Status) => void,
): { send: (msg: ClientMessage) => boolean; close: () => void } {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = async () => {
    if (closed) return;
    onStatus("connecting");
    const info = await getCoreInfo().catch(() => null);
    if (!info) return schedule();
    ws = new WebSocket(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`);
    ws.onopen = () => {
      retry = 0;
      onStatus("online");
    };
    ws.onmessage = (e) => onMessage(JSON.parse(String(e.data)) as ServerMessage);
    ws.onclose = () => {
      onStatus("offline");
      schedule();
    };
  };

  const schedule = () => {
    if (closed) return;
    retry = Math.min(retry + 1, 6);
    timer = setTimeout(open, 400 * 2 ** retry);
  };

  void open();

  return {
    send: (msg) => {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
