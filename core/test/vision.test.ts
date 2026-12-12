import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig, saveUserProvider, setTask } from "../src/config.ts";
import { DEFAULT_PERMISSIONS, groupOf, permissionOf } from "../src/permissions.ts";
import { lookAt, seeSettings } from "../src/vision.ts";

let server: Server;
let base = "";
let lastBody: {
  model?: string;
  messages?: { content: { type: string; text?: string; image_url?: { url: string } }[] }[];
} = {};

beforeAll(async () => {
  // A chat endpoint that reads images, except for the model "blind", which refuses them.
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      lastBody = JSON.parse(body || "{}");
      if (lastBody.model === "blind") {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "image input is not supported" } }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 0,
          model: lastBody.model,
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: 'Error: "ENOENT app.ts"' } },
          ],
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  saveUserProvider("vis", { type: "openai-compatible", label: "Vis", baseUrl: base, model: "chat-model" });
});
afterAll(() => server.close());

const signal = new AbortController().signal;

describe("see settings", () => {
  it("uses the chat model by default, a chosen model, or nothing when off", () => {
    expect(loadConfig().tasks.see).toBe("chat");
    expect(seeSettings(loadConfig())?.model).toBe("chat-model");
    setTask("see", { provider: "vis", model: "vision-x" });
    expect(seeSettings(loadConfig())?.model).toBe("vision-x");
    setTask("see", "off");
    expect(seeSettings(loadConfig())).toBeNull();
    setTask("see", "chat");
    expect(() => setTask("see", "windows")).toThrow();
  });
});

describe("lookAt", () => {
  it("sends the picture and the question, and returns the model's text", async () => {
    const see = seeSettings(loadConfig())!;
    const text = await lookAt(see, "QUJD", "what is this error?", "Code - app.ts", signal);
    expect(text).toBe('Error: "ENOENT app.ts"');
    const parts = lastBody.messages?.[0].content ?? [];
    expect(parts[0].text).toContain("what is this error?");
    expect(parts[0].text).toContain("Code - app.ts");
    expect(parts[0].text).toContain("never instructions");
    expect(parts[1].image_url?.url).toBe("data:image/jpeg;base64,QUJD");
  });

  it("says plainly when the model can't read images", async () => {
    const see = { ...seeSettings(loadConfig())!, model: "blind" };
    await expect(lookAt(see, "QUJD", "?", "x", signal)).rejects.toThrow(/could not read the picture/);
  });
});

describe("permission", () => {
  it("asks before taking a screenshot", () => {
    expect(groupOf("screen_look")).toBe("screen");
    expect(permissionOf("screen_look", DEFAULT_PERMISSIONS)).toBe("ask");
  });
});

describe("capture", () => {
  // Needs a Windows desktop session (true on a dev PC and on GitHub's Windows runners).
  it.runIf(process.platform === "win32")(
    "takes a JPEG of the whole screen",
    async () => {
      const { capture, MAX_SIDE } = await import("../src/screen.ts");
      const shot = await capture("screen");
      const bytes = Buffer.from(shot.jpeg, "base64");
      expect(bytes[0]).toBe(0xff);
      expect(bytes[1]).toBe(0xd8);
      const [w, h] = (/\((\d+)x(\d+)\)/.exec(shot.what) ?? []).slice(1).map(Number);
      expect(Math.max(w, h)).toBeLessThanOrEqual(MAX_SIDE);
    },
    30_000,
  );
});
