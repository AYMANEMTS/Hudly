// API keys the user types in Settings. Stored in DATA_DIR/keys.json, encrypted with Windows
// DPAPI (CurrentUser): only this Windows account on this PC can decrypt them. Kept in memory
// after startup so chats never wait on decryption. Keys never go on a command line: they pass
// to PowerShell through stdin.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./paths.ts";

const FILE = join(DATA_DIR, "keys.json");
const cache = new Map<string, string>();

const SCRIPT = (mode: "Protect" | "Unprotect") => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Security
$items = [Console]::In.ReadToEnd() | ConvertFrom-Json
$out = @{}
foreach ($p in $items.PSObject.Properties) {
  ${
    mode === "Protect"
      ? "$bytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($p.Value), $null, 'CurrentUser'); $out[$p.Name] = [Convert]::ToBase64String($bytes)"
      : "$bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($p.Value), $null, 'CurrentUser'); $out[$p.Name] = [Text.Encoding]::UTF8.GetString($bytes)"
  }
}
$out | ConvertTo-Json -Compress
`;

function dpapi(mode: "Protect" | "Unprotect", items: Record<string, string>): Promise<Record<string, string>> {
  if (Object.keys(items).length === 0) return Promise.resolve({});
  // Other systems (dev only): no DPAPI, so just base64. The product targets Windows.
  if (process.platform !== "win32") {
    const conv = (v: string) =>
      Buffer.from(v, mode === "Protect" ? "utf8" : "base64").toString(mode === "Protect" ? "base64" : "utf8");
    return Promise.resolve(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, conv(v)])));
  }
  return new Promise((done, fail) => {
    const ps = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT(mode)],
      {
        windowsHide: true,
      },
    );
    let out = "";
    let err = "";
    ps.stdout.on("data", (d) => (out += d));
    ps.stderr.on("data", (d) => (err += d));
    ps.on("error", fail);
    ps.on("close", (code) => {
      if (code !== 0)
        return fail(new Error(`Could not ${mode.toLowerCase()} the API keys: ${err.trim().slice(0, 300)}`));
      try {
        done(JSON.parse(out.trim() || "{}") as Record<string, string>);
      } catch {
        fail(new Error("Could not read the API keys."));
      }
    });
    ps.stdin.end(JSON.stringify(items));
  });
}

function readFile(): Record<string, string> {
  return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Record<string, string>) : {};
}

/** Decrypts every saved key into memory. Call once at startup. */
export async function loadKeys(): Promise<void> {
  const plain = await dpapi("Unprotect", readFile());
  cache.clear();
  for (const [k, v] of Object.entries(plain)) cache.set(k, v);
}

export function getKey(id: string): string | undefined {
  return cache.get(id);
}

export async function setKey(id: string, value: string): Promise<void> {
  const encrypted = await dpapi("Protect", { [id]: value });
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify({ ...readFile(), ...encrypted }, null, 2));
  cache.set(id, value);
}

export function deleteKey(id: string): void {
  const all = readFile();
  delete all[id];
  writeFileSync(FILE, JSON.stringify(all, null, 2));
  cache.delete(id);
}
