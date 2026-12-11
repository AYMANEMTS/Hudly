import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["core/test/**/*.test.ts"],
    // Points %APPDATA% at a temp folder so tests never touch the user's real data.
    setupFiles: ["core/test/setup.ts"],
  },
});
