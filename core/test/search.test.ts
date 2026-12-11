import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATA_DIR } from "../src/paths.ts";
import { appById, matchScore, projectPath, searchLocal, setAppsForTest } from "../src/search.ts";

describe("matchScore", () => {
  it("ranks whole name > prefix > word start > inside > initials", () => {
    const scores = [
      matchScore("code", "Code"),
      matchScore("vis", "Visual Studio Code"),
      matchScore("stu", "Visual Studio Code"),
      matchScore("tudi", "Visual Studio Code"),
      matchScore("vsc", "Visual Studio Code"),
    ];
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores.every((s) => s > 0)).toBe(true);
  });

  it("treats _ - . as spaces and ignores case and accents", () => {
    expect(matchScore("shop api", "shop_api-prod")).toBeGreaterThan(0);
    expect(matchScore("PARAMETRES", "Paramètres")).toBe(100);
  });

  it("matches every word of a multi-word query", () => {
    expect(matchScore("vis code", "Visual Studio Code")).toBeGreaterThan(0);
    expect(matchScore("vis zzz", "Visual Studio Code")).toBe(0);
  });

  it("returns 0 when nothing matches", () => {
    expect(matchScore("xyz", "Brave")).toBe(0);
    expect(matchScore("", "Brave")).toBe(0);
  });
});

describe("searchLocal", () => {
  beforeAll(() => {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(
      join(DATA_DIR, "projects.json"),
      JSON.stringify({
        projects: {
          "shop-api": { name: "shop-api", repo: null, aliases: ["shop backend"], stack: "Laravel" },
          hidden: { name: "hidden", repo: null, aliases: [], stack: "", ignore: true },
        },
      }),
    );
    writeFileSync(
      join(DATA_DIR, "profile.local.json"),
      JSON.stringify({
        checkouts: {
          "shop-api": [
            { path: "C:\\code\\shop-api-dev", env: "dev" },
            { path: "C:\\code\\shop-api-prod", env: "prod" },
          ],
          hidden: [{ path: "C:\\code\\hidden", env: null }],
        },
      }),
    );
    setAppsForTest([
      { name: "Shopify", id: "shopify.app" },
      { name: "Brave", id: "Brave" },
    ]);
  });

  it("finds one row per project copy, before apps with the same score", () => {
    const r = searchLocal("shop");
    expect(r.map((x) => `${x.kind}:${x.id}`)).toEqual(["project:shop-api#0", "project:shop-api#1", "app:shopify.app"]);
    expect(r[0].subtitle).toContain("dev");
  });

  it("finds a project by alias and skips ignored ones", () => {
    expect(searchLocal("backend")[0].id).toBe("shop-api#0");
    expect(searchLocal("hidden")).toEqual([]);
  });

  it("maps ids back to known paths and apps only", () => {
    expect(projectPath("shop-api#1")).toBe("C:\\code\\shop-api-prod");
    expect(projectPath("shop-api#9")).toBeUndefined();
    expect(projectPath("nope#0")).toBeUndefined();
    expect(appById("Brave")?.name).toBe("Brave");
    expect(appById("calc.exe")).toBeUndefined();
  });

  it("returns nothing for an empty query", () => {
    expect(searchLocal("  ")).toEqual([]);
  });
});
