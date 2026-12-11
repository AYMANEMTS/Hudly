import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { deleteSession, listSessions, loadSession, SESSIONS_DIR } from "../src/sessions.ts";

const write = (id: string, messages: unknown, ageMinutes: number) => {
  const file = join(SESSIONS_DIR, `${id}.json`);
  writeFileSync(file, typeof messages === "string" ? messages : JSON.stringify(messages));
  const t = new Date(Date.now() - ageMinutes * 60_000);
  utimesSync(file, t, t);
};

describe("sessions", () => {
  beforeAll(() => {
    mkdirSync(SESSIONS_DIR, { recursive: true });
    write(
      "old",
      [
        { role: "user", content: "Open the shop backend" },
        { role: "assistant", content: "Opened shop-api in VS Code." },
      ],
      60,
    );
    write(
      "new",
      [
        { role: "system", content: "hidden" },
        { role: "user", content: [{ type: "text", text: "Chno kayn f l'écran?" }] },
        { role: "assistant", content: "" },
        { role: "tool", content: "secret tool output" },
        { role: "assistant", content: "Kayn VS Code\nw Brave." },
      ],
      5,
    );
    write("broken", "{not json", 1);
  });

  it("lists newest first, skips broken files, and keeps only visible text", () => {
    const list = listSessions();
    expect(list.map((s) => s.id)).toEqual(["new", "old"]);
    expect(list[0]).toMatchObject({ title: "Chno kayn f l'écran?", preview: "Kayn VS Code w Brave.", count: 2 });
  });

  it("filters by every word, ignoring case and accents", () => {
    expect(listSessions("ecran brave").map((s) => s.id)).toEqual(["new"]);
    expect(listSessions("SHOP vs code").map((s) => s.id)).toEqual(["old"]);
    expect(listSessions("secret")).toEqual([]); // tool output is not searched
  });

  it("loads a chat as user/assistant messages", () => {
    expect(loadSession("old")).toEqual([
      { role: "user", text: "Open the shop backend" },
      { role: "assistant", text: "Opened shop-api in VS Code." },
    ]);
    expect(loadSession("missing")).toBeNull();
  });

  it("refuses ids that could leave the folder", () => {
    expect(loadSession("../settings")).toBeNull();
    expect(deleteSession("..\\keys")).toBe(false);
  });

  it("deletes a chat", () => {
    expect(deleteSession("old")).toBe(true);
    expect(existsSync(join(SESSIONS_DIR, "old.json"))).toBe(false);
    expect(deleteSession("old")).toBe(false);
  });
});
