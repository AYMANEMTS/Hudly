import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs before each test file's imports, so DATA_DIR resolves inside this temp folder.
process.env.APPDATA = mkdtempSync(join(tmpdir(), "hudly-test-"));
