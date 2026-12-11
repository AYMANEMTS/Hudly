// Provider health: can each AI be reached right now? One quick GET /models per server, in
// parallel. Any HTTP answer means the server is up (some have no /models); 401/403 means the
// key is refused; no answer means it is off or unreachable (e.g. Ollama not started).

import type { ProviderHealth } from "../../shared/protocol.ts";
import { apiKeyFor, loadConfig, providerReady, type ProviderConfig } from "./config.ts";

const TIMEOUT_MS = 6000;

/** Why a fetch failed, in words the user can act on. */
export function unreachableReason(err: unknown, timedOut: boolean): string {
  if (timedOut) return `No answer in ${TIMEOUT_MS / 1000} s.`;
  const cause = (err as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? (err as { code?: string })?.code;
  if (code === "ECONNREFUSED") return "Not running (connection refused).";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "Server name not found. Check the address or the internet.";
  return err instanceof Error ? err.message : String(err);
}

export async function checkOne(p: ProviderConfig): Promise<ProviderHealth> {
  if (p.type !== "openai-compatible") return { state: "unknown" };
  if (!providerReady(p)) return { state: "nokey" };
  const key = apiKeyFor(p);
  const started = Date.now();
  const abort = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetch(`${p.baseUrl.replace(/\/+$/, "")}/models`, {
      headers: key ? { Authorization: `Bearer ${key}`, "x-api-key": key } : {},
      signal: abort,
    });
    await res.body?.cancel();
    const ms = Date.now() - started;
    if (res.status === 401 || res.status === 403) return { state: "key", ms, message: "The API key was refused." };
    return { state: "ok", ms };
  } catch (err) {
    return { state: "down", message: unreachableReason(err, abort.aborted) };
  }
}

/** Health of every provider, keyed by id. */
export async function checkHealth(): Promise<Record<string, ProviderHealth>> {
  const providers = Object.entries(loadConfig().providers);
  const results = await Promise.all(providers.map(async ([id, p]) => [id, await checkOne(p)] as const));
  return Object.fromEntries(results);
}
