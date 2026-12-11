import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Where the shipped files live (hudly.config.json defaults).
 * Dev: the repo root (core/src/ -> ../../). Installed app: the Rust side passes HUDLY_ROOT.
 */
export const ROOT = process.env.HUDLY_ROOT ?? resolve(import.meta.dirname, "..", "..");

/**
 * Per-user data: settings, encrypted keys, memory, chat history, and what the app learns about
 * this PC (projects.json, profile.local.json). Never in git, and the same in dev and installed.
 */
export const DATA_DIR = process.env.APPDATA ? join(process.env.APPDATA, "Hudly") : join(homedir(), ".hudly");
