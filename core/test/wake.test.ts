import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { applyWake, onWake, wakeInfo, wakePhrases } from "../src/desktop/wake.ts";
import { desktop, ps } from "../src/desktop/desktop.ts";

const windows = process.platform === "win32";
const SCRIPT = join(import.meta.dirname, "..", "src", "desktop", "wake.ps1");

describe("wake phrases", () => {
  it("follow the assistant's name", () => {
    expect(wakePhrases("Hudly")).toEqual(["hey hudly", "ok hudly", "hi hudly"]);
    expect(wakePhrases("  Jarvis ")).toEqual(["hey jarvis", "ok jarvis", "hi jarvis"]);
    // A "|" would split the grammar's list.
    expect(wakePhrases("a|b")[0]).toBe("hey a b");
    expect(wakePhrases("")[0]).toBe("hey hudly");
  });
});

/** A WAV of the Windows voice saying `text`, to feed the recognizer instead of the mic. */
async function speechFile(text: string): Promise<string> {
  const file = join(mkdtempSync(join(tmpdir(), "hudly-wake-")), "say.wav");
  const b64 = await desktop(
    [
      "Add-Type -AssemblyName System.Speech",
      "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "$m = New-Object System.IO.MemoryStream",
      `try { $s.SetOutputToWaveStream($m); $s.Speak(${ps(text)}) } finally { $s.Dispose() }`,
      "[Convert]::ToBase64String($m.ToArray())",
    ].join("\n"),
    60_000,
  );
  writeFileSync(file, Buffer.from(b64, "base64"));
  return file;
}

/** Runs wake.ps1 on a file until it has read it all; returns its lines. */
function listenTo(wav: string): Promise<string[]> {
  return new Promise((done) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], {
      windowsHide: true,
      env: { ...process.env, HUDLY_WAKE_PHRASES: wakePhrases("Hudly").join("|"), HUDLY_WAKE_WAV: wav },
    });
    const lines: string[] = [];
    createInterface({ input: child.stdout }).on("line", (line) => {
      lines.push(line);
      if (line === "END" || line.startsWith("ERROR")) child.kill();
    });
    child.on("exit", () => done(lines));
  });
}

describe.skipIf(!windows)("wake word listener (Windows speech recognition)", () => {
  afterEach(() => {
    delete process.env.HUDLY_WAKE_WAV;
    applyWake(false, "Hudly");
  });

  it("hears the phrase and ignores ordinary talk", async () => {
    const lines = await listenTo(await speechFile("Hey Hudly."));
    expect(lines[0]).toMatch(/^READY /);
    expect(lines.some((l) => /^WAKE 0\.\d+ hey hudly$/.test(l))).toBe(true);

    const talk = await listenTo(await speechFile("Hey buddy, the weather is nice today, let's run the tests."));
    expect(talk.some((l) => l.startsWith("WAKE"))).toBe(false);
  }, 60_000);

  it("tells the app when it is heard, and goes off again", async () => {
    process.env.HUDLY_WAKE_WAV = await speechFile("Hey Hudly.");
    const events: string[] = [];
    onWake((e) => events.push(e.type === "heard" ? "heard" : e.info.state));
    applyWake(true, "Hudly");
    expect(wakeInfo()).toMatchObject({ enabled: true, state: "starting", phrase: "Hey Hudly" });
    await expect.poll(() => events.includes("heard"), { timeout: 30_000, interval: 200 }).toBe(true);
    expect(events).toContain("listening");
    applyWake(false, "Hudly");
    expect(wakeInfo()).toMatchObject({ enabled: false, state: "off" });
  }, 60_000);

  it("shows an error instead of retrying forever", async () => {
    process.env.HUDLY_WAKE_WAV = join(tmpdir(), "no-such-file-hudly.wav");
    applyWake(true, "Hudly");
    await expect.poll(() => wakeInfo().state, { timeout: 30_000, interval: 200 }).toBe("error");
    expect(wakeInfo().message).toBeTruthy();
  }, 60_000);
});
