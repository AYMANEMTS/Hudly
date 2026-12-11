import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import OpenAI from "openai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenAICompatibleProvider } from "../src/config.ts";
import { checkOne } from "../src/health.ts";
import { cleanBackups } from "../src/providers-admin.ts";
import { describe as describeError } from "../src/providers/openai-compatible.ts";

let server: Server;
let base = "";
/** A port nothing listens on: like Ollama when it is not started. */
let closed = "";
const provider = (baseUrl: string): OpenAICompatibleProvider => ({ type: "openai-compatible", baseUrl, model: "m" });

beforeAll(async () => {
  // /bad answers 401 like a refused key; everything else 404 like a server with no /models.
  server = createServer((req, res) => {
    res.writeHead(req.url?.startsWith("/bad") ? 401 : 404);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tmp = createServer();
  await new Promise<void>((done) => tmp.listen(0, "127.0.0.1", done));
  closed = `http://127.0.0.1:${(tmp.address() as AddressInfo).port}/v1`;
  await new Promise((done) => tmp.close(done));
});
afterAll(() => server.close());

describe("checkOne", () => {
  it("counts any HTTP answer as reachable", async () => {
    const h = await checkOne(provider(`${base}/v1`));
    expect(h.state).toBe("ok");
    expect(h.ms).toBeGreaterThanOrEqual(0);
  });

  it("reports a refused key", async () => {
    expect((await checkOne(provider(`${base}/bad`))).state).toBe("key");
  });

  it("reports a server that is not running", async () => {
    const h = await checkOne(provider(closed));
    expect(h.state).toBe("down");
    expect(h.message).toMatch(/not running|refused/i);
  });

  it("does not call a server whose key is missing", async () => {
    const h = await checkOne({ ...provider(`${base}/v1`), apiKeyEnv: "HUDLY_TEST_MISSING_KEY" });
    expect(h.state).toBe("nokey");
  });
});

describe("chat errors", () => {
  it("names the server and stops trying other models when it can't be reached", async () => {
    const api = new OpenAI({ baseURL: closed, apiKey: "x", maxRetries: 0 });
    const err = await api.models.list().catch((e: unknown) => e);
    const d = describeError(err, { baseUrl: closed, label: "Ollama" });
    expect(d.fatal).toBe(true);
    expect(d.message).toContain(`Can't reach Ollama at ${closed}: Not running`);
  });
});

describe("cleanBackups", () => {
  it("keeps up to 3 distinct models, never the main one", () => {
    expect(cleanBackups("a", [" b ", "a", "b", "", "c", "d", "e"])).toEqual(["b", "c", "d"]);
    expect(cleanBackups("a", undefined)).toEqual([]);
  });
});
