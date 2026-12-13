// Packs the Node core for the installer (run by `tauri build` through beforeBuildCommand).
//
// Output: src-tauri/runtime/, shipped next to Hudly.exe as a Tauri resource:
//   node.exe                   the Node that runs the core (copied from the one running this script)
//   hudly.config.json          clean product defaults (user changes go to %APPDATA%/Hudly/settings.json)
//   core/index.mjs             the whole core in one file (TypeScript stripped, deps inlined)
//   core/desktop.ps1           the Windows UI Automation helper, read at runtime
//   core/wake.ps1              the wake word listener (Windows speech recognition)
//   core/node_modules/playwright-core   kept as files: it reads its own package files at runtime
//
// The Claude Agent SDK is left out (it spawns its own CLI from its package folder); the core
// imports it lazily and tells the user to connect Claude with an API key instead.

import { build } from "esbuild";
import { cpSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "src-tauri", "runtime");
const CORE = join(ROOT, "core");

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "core", "node_modules"), { recursive: true });

await build({
  entryPoints: [join(CORE, "src", "index.ts")],
  outfile: join(OUT, "core", "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // ws's optional native speedups; it works without them.
  external: ["playwright-core", "bufferutil", "utf-8-validate"],
  // CommonJS deps call require(); give the ES module one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [
    {
      // Keep the lazy `import("./providers/claude-agent.ts")` as a real runtime import, so the
      // missing SDK only matters if someone picks that provider (bundling it would hoist the import).
      name: "skip-claude-agent",
      setup(b) {
        b.onResolve({ filter: /claude-agent\.ts$/ }, (args) => ({ path: args.path, external: true }));
      },
    },
  ],
  logLevel: "warning",
});

// pnpm links packages; copy the real folder so the installer gets files, not a link.
const requireCore = createRequire(join(CORE, "package.json"));
const playwright = dirname(realpathSync(requireCore.resolve("playwright-core/package.json")));
cpSync(playwright, join(OUT, "core", "node_modules", "playwright-core"), { recursive: true, dereference: true });

cpSync(join(CORE, "src", "desktop", "desktop.ps1"), join(OUT, "core", "desktop.ps1"));
cpSync(join(CORE, "src", "desktop", "wake.ps1"), join(OUT, "core", "wake.ps1"));
// The repo config is already the clean product default: no providers, no user name.
cpSync(join(ROOT, "hudly.config.json"), join(OUT, "hudly.config.json"));
cpSync(process.execPath, join(OUT, "node.exe"));

console.log(`core packed into ${OUT} (node ${process.version})`);
