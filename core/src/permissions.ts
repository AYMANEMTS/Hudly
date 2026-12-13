// Which tools the assistant may use, per group, as the user set it in Settings → Permissions.
// allow: the tool runs as usual (risky actions inside it still ask). ask: the user confirms every
// call. deny: the model never sees the tools, and a call to one is refused.

import type { PermissionLevel, Permissions, ToolGroup } from "../../shared/protocol.ts";
import { levelsFor, TOOL_GROUPS } from "../../shared/protocol.ts";

export { levelsFor };

const GROUP_OF: Record<string, ToolGroup> = {
  list_files: "files",
  read_file: "files",
  list_apps: "apps",
  system_info: "apps",
  open: "apps",
  read_clipboard: "clipboard",
  write_clipboard: "clipboard",
  run_powershell: "powershell",
  browser_open: "browser",
  browser_read: "browser",
  browser_click: "browser",
  browser_type: "browser",
  browser_press: "browser",
  browser_back: "browser",
  browser_tabs: "browser",
  desktop_windows: "desktop",
  desktop_read: "desktop",
  desktop_focus: "desktop",
  desktop_click: "desktop",
  desktop_type: "desktop",
  desktop_keys: "desktop",
  list_projects: "projects",
  open_project: "projects",
  scan_projects: "projects",
  // Read-only, inside the user's own projects (secret files are skipped).
  code_search: "projects",
  work_activity: "work",
  project_context: "work",
  remember: "memory",
  update_memory: "memory",
  forget: "memory",
  recall: "memory",
  agent_run: "agents",
  screen_look: "screen",
  // Reading or stopping a job changes no code.
  agent_status: "work",
  agent_stop: "work",
};

export const DEFAULT_PERMISSIONS: Permissions = {
  files: "allow",
  apps: "allow",
  clipboard: "allow",
  // Arbitrary commands always ask: "allow" is not offered for this group.
  powershell: "ask",
  browser: "allow",
  desktop: "allow",
  projects: "allow",
  work: "allow",
  memory: "allow",
  // An agent edits code: the user reads the task before it starts.
  agents: "ask",
  // A screenshot can show anything (mail, chats, bank pages) and goes to the AI: ask first.
  screen: "ask",
  // Third-party servers can do anything: confirm each call until the user trusts them.
  mcp: "ask",
};

export function groupOf(tool: string): ToolGroup | null {
  if (tool.startsWith("mcp__")) return "mcp";
  return GROUP_OF[tool] ?? null;
}

/** Defaults with the user's choices on top; values that are not allowed for a group are ignored. */
export function resolvePermissions(user: Partial<Record<string, string>> = {}): Permissions {
  const out = { ...DEFAULT_PERMISSIONS };
  for (const g of TOOL_GROUPS) {
    const level = user[g] as PermissionLevel | undefined;
    if (level && levelsFor(g).includes(level)) out[g] = level;
  }
  return out;
}

/** What a tool may do; tools outside any group are always allowed. */
export function permissionOf(tool: string, permissions: Permissions): PermissionLevel {
  const g = groupOf(tool);
  return g ? permissions[g] : "allow";
}
