// Settings screen backend: try an AI server (list its models, send one tiny chat), then save it
// as one of the user's providers with its key encrypted (keys.ts). Any OpenAI-compatible server
// works: OpenAI, Gemini, Claude, OpenRouter, Groq, Ollama, LM Studio...

import OpenAI from "openai";
import {
  apiKeyFor,
  loadConfig,
  type OpenAICompatibleProvider,
  removeUserProvider,
  saveUserProvider,
  userProviderIds,
} from "./config.ts";
import { deleteKey, setKey } from "./keys.ts";
import { friendlyError } from "./providers/types.ts";

/** The key to use: the one just typed, else the one saved for that provider. */
function keyFor(id: string | undefined, typed: string | undefined): string | undefined {
  if (typed?.trim()) return typed.trim();
  const saved = id ? loadConfig().providers[id] : undefined;
  return saved ? apiKeyFor(saved) : undefined;
}

function cleanUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(u)) throw new Error("The server address must start with http:// or https://");
  return u;
}

const message = (err: unknown) => friendlyError(err instanceof Error ? err.message : String(err)).slice(0, 300);

export async function checkProvider(req: { id?: string; baseUrl: string; apiKey?: string; model?: string }): Promise<{
  ok: boolean;
  message: string;
  models: string[];
}> {
  let baseURL: string;
  try {
    baseURL = cleanUrl(req.baseUrl);
  } catch (err) {
    return { ok: false, message: message(err), models: [] };
  }
  const api = new OpenAI({
    baseURL,
    apiKey: keyFor(req.id, req.apiKey) ?? "not-needed",
    maxRetries: 0,
    timeout: 30_000,
  });

  // Model list: nice to have (some servers don't offer it), so its failure is not fatal.
  let models: string[] = [];
  let listError = "";
  try {
    for await (const m of api.models.list()) {
      models.push(m.id);
      if (models.length >= 500) break;
    }
    models = [...new Set(models)].sort();
  } catch (err) {
    listError = message(err);
  }

  if (!req.model?.trim()) {
    if (models.length) return { ok: true, message: `Connected. ${models.length} models found.`, models };
    return {
      ok: false,
      message: listError || "The server answered but listed no models. Type the model name.",
      models,
    };
  }

  try {
    const res = await api.chat.completions.create({
      model: req.model.trim(),
      messages: [{ role: "user", content: "Reply with the single word: OK" }],
    });
    const reply = (res.choices[0]?.message?.content ?? "").trim();
    return {
      ok: true,
      message: `Works. ${req.model.trim()} replied${reply ? `: "${reply.slice(0, 40)}"` : "."}`,
      models,
    };
  } catch (err) {
    return { ok: false, message: message(err), models };
  }
}

/** Ids are short and safe; one the shipped config already uses gets a suffix, so it never overwrites it. */
function safeId(raw: string): string {
  let id =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "my-ai";
  const config = loadConfig();
  const mine = new Set(userProviderIds());
  while (config.providers[id] && !mine.has(id)) id = `${id}-mine`;
  return id;
}

export async function saveProvider(req: {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  fallbackModels?: string[];
}): Promise<string> {
  const id = safeId(req.id);
  const baseUrl = cleanUrl(req.baseUrl);
  const model = req.model.trim();
  if (!model) throw new Error("Choose a model.");
  const typedKey = req.apiKey?.trim();
  if (typedKey) await setKey(id, typedKey);
  // Editing without typing the key again keeps the saved one. Local servers (Ollama, LM Studio) have none.
  const old = loadConfig().providers[id];
  const hasKey = Boolean(typedKey) || (old?.type === "openai-compatible" && Boolean(old.keyId));
  const provider: OpenAICompatibleProvider = {
    type: "openai-compatible",
    label: req.label.trim() || id,
    baseUrl,
    model,
    ...(hasKey ? { keyId: id } : {}),
  };
  const backups = cleanBackups(model, req.fallbackModels);
  if (backups.length) provider.fallbackModels = backups;
  saveUserProvider(id, provider);
  return id;
}

/** Up to 3 distinct backup models, never the main one. */
export function cleanBackups(model: string, list: string[] | undefined): string[] {
  const seen = new Set([model]);
  const out: string[] = [];
  for (const raw of list ?? []) {
    const m = raw.trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    out.push(m);
    if (out.length === 3) break;
  }
  return out;
}

export function removeProvider(id: string): void {
  if (!userProviderIds().includes(id)) throw new Error("Only AI providers you added can be removed.");
  removeUserProvider(id);
  deleteKey(id);
}
