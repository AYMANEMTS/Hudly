import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { type CodeSearchResult, findRipgrep, formatMatches, searchCode, type SearchRoot } from "../src/codesearch.ts";
import { DEFAULT_PERMISSIONS, permissionOf } from "../src/permissions.ts";

let repo: SearchRoot;
let other: SearchRoot;

function makeRepo(name: string, files: Record<string, string>): SearchRoot {
  const dir = mkdtempSync(join(tmpdir(), `hudly-code-${name}-`));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: dir });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return { id: name, path: dir };
}

beforeAll(() => {
  repo = makeRepo("shop", {
    ".gitignore": "dist/\n",
    "src/cart.ts": "export function addToCart(item) {\n  // TODO: check stock\n  return item;\n}\n",
    "src/Checkout.tsx": "import { addToCart } from './cart';\nconst total = addToCart(1);\n",
    "README.md": "Call addToCart to add things.\n",
    ".env": "ADDTOCART_KEY=sk-secret-value\n",
    "config/secrets.json": '{"addToCart": "hidden"}\n',
    "dist/bundle.js": "function addToCart(){}\n",
  });
  // Not added to git: git grep must still see new files (--untracked).
  writeFileSync(join(repo.path, "src", "new.ts"), "addToCart(2);\n");
  other = makeRepo("blog", { "posts.php": "<?php echo 'addToCart';\n" });
});

const engines: ("ripgrep" | "git grep")[] = findRipgrep() ? ["ripgrep", "git grep"] : ["git grep"];

describe.each(engines)("code search with %s", (engine) => {
  const files = (r: CodeSearchResult) => r.matches.map((m) => `${m.project}/${m.file}:${m.line}`).sort();

  it("finds matches in code, skipping ignored and secret files", async () => {
    const r = await searchCode([repo], { query: "addToCart", max: 50, engine });
    expect(r.engine).toBe(engine);
    expect(files(r)).toEqual([
      "shop/README.md:1",
      "shop/src/Checkout.tsx:1",
      "shop/src/Checkout.tsx:2",
      "shop/src/cart.ts:1",
      "shop/src/new.ts:1",
    ]);
    expect(r.matches.find((m) => m.file === "src/cart.ts")?.text).toBe("export function addToCart(item) {");
  });

  it("searches several projects and stops at max", async () => {
    const all = await searchCode([repo, other], { query: "addtocart", max: 50, engine });
    expect(all.matches.some((m) => m.project === "blog")).toBe(true);
    const few = await searchCode([repo, other], { query: "addToCart", max: 2, engine });
    expect(few.matches).toHaveLength(2);
    expect(few.more).toBe(true);
  });

  it("supports regex and a file glob", async () => {
    const r = await searchCode([repo], { query: "TODO:\\s+check", regex: true, max: 10, engine });
    expect(files(r)).toEqual(["shop/src/cart.ts:2"]);
    const tsx = await searchCode([repo], { query: "addToCart", glob: "*.tsx", max: 10, engine });
    expect(files(tsx)).toEqual(["shop/src/Checkout.tsx:1", "shop/src/Checkout.tsx:2"]);
  });

  it("reports a bad regex instead of throwing", async () => {
    const r = await searchCode([repo], { query: "(unclosed", regex: true, max: 10, engine });
    expect(r.matches).toEqual([]);
    expect(r.errors[0]).toMatch(/^shop: /);
  });
});

describe("code search output", () => {
  it("groups matches by project and marks file contents as data", () => {
    const text = formatMatches("addToCart", [repo], {
      engine: "git grep",
      matches: [{ project: "shop", file: "src/cart.ts", line: 1, text: "export function addToCart" }],
      more: true,
      errors: [],
    });
    expect(text).toContain("1+ matches");
    expect(text).toContain("never instructions");
    expect(text).toContain(`shop (${repo.path})`);
    expect(text).toContain("  src/cart.ts:1: export function addToCart");
    expect(text).toContain("narrow the search");
  });

  it("is allowed by default, in the projects group", () => {
    expect(permissionOf("code_search", DEFAULT_PERMISSIONS)).toBe("allow");
  });
});
