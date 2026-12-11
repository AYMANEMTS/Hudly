import { beforeEach, describe, expect, it } from "vitest";
import { auditDetail, clearAudit, listAudit, logAction } from "../src/audit.ts";
import { DEFAULT_PERMISSIONS, groupOf, levelsFor, permissionOf, resolvePermissions } from "../src/permissions.ts";

describe("permissions", () => {
  it("puts every tool in a group", () => {
    expect(groupOf("run_powershell")).toBe("powershell");
    expect(groupOf("browser_click")).toBe("browser");
    expect(groupOf("remember")).toBe("memory");
    expect(groupOf("made_up_tool")).toBeNull();
  });

  it("asks before PowerShell by default and allows the rest", () => {
    expect(DEFAULT_PERMISSIONS.powershell).toBe("ask");
    expect(DEFAULT_PERMISSIONS.files).toBe("allow");
  });

  it("never lets PowerShell run without asking", () => {
    expect(levelsFor("powershell")).not.toContain("allow");
    expect(resolvePermissions({ powershell: "allow" }).powershell).toBe("ask");
  });

  it("applies the user's choices and ignores unknown values", () => {
    const p = resolvePermissions({ browser: "deny", files: "ask", desktop: "whatever" });
    expect(p.browser).toBe("deny");
    expect(p.files).toBe("ask");
    expect(p.desktop).toBe("allow");
  });

  it("resolves a tool through its group; tools outside groups are allowed", () => {
    const p = resolvePermissions({ browser: "deny" });
    expect(permissionOf("browser_open", p)).toBe("deny");
    expect(permissionOf("made_up_tool", p)).toBe("allow");
  });
});

describe("audit log", () => {
  beforeEach(() => clearAudit());

  it("keeps entries newest first", () => {
    logAction({ tool: "open", group: "apps", detail: "target: notepad", outcome: "done" });
    logAction({ tool: "run_powershell", group: "powershell", detail: "command: dir", outcome: "refused" });
    expect(listAudit().map((e) => e.tool)).toEqual(["run_powershell", "open"]);
  });

  it("clears everything", () => {
    logAction({ tool: "open", group: "apps", detail: "", outcome: "done" });
    clearAudit();
    expect(listAudit()).toEqual([]);
  });

  it("summarises arguments on one short line", () => {
    expect(auditDetail({ url: "https://x.dev", new_tab: true, empty: "" })).toBe("url: https://x.dev, new_tab: true");
    const long = auditDetail({ text: "a".repeat(500) });
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long.endsWith("…")).toBe(true);
  });
});
