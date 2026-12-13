import { describe, expect, it } from "vitest";
import { Loadout, LoadoutMcpServer, SkillSource, emptyLoadout, parseDashboardMessage } from "./index.ts";

const source = { repo: "anthropics/skills", path: "skills/pdf", commit: "f".repeat(40) };
const skill = { name: "pdf", description: "", source, digest: "0".repeat(64), files: 1, bytes: 10 };

describe("Loadout", () => {
  it("checks Claude permissions on fresh and older loadouts with missing settings", () => {
    expect(emptyLoadout.defaults.claude.permissions).toBe("read-only");
    const codex = { permissions: "full-access" };
    for (const defaults of [undefined, { codex }, { codex, claude: { model: "opus" } }]) {
      const saved = Loadout.parse({ ...emptyLoadout, revision: 3, defaults });
      expect(saved.defaults.claude.permissions).toBe("read-only");
      expect(saved.defaults.codex.permissions).toBe(defaults ? "full-access" : "workspace-write");
    }
  });

  it("rejects a skill folder that climbs out of the repo", () => {
    for (const path of ["../x", "skills/../../x", "/etc", "skills/./x", "skills//x"]) {
      expect(SkillSource.safeParse({ ...source, path }).success, path).toBe(false);
    }
    expect(SkillSource.safeParse({ ...source, path: "" }).success).toBe(true);
  });

  it("pins skills to a full commit", () => {
    expect(SkillSource.safeParse({ ...source, commit: "main" }).success).toBe(false);
    expect(SkillSource.safeParse({ ...source, commit: "f".repeat(7) }).success).toBe(false);
  });

  it("takes an MCP server as an executable and arguments, never a shell line or the bridge's name", () => {
    expect(LoadoutMcpServer.safeParse({ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"] }).success).toBe(true);
    expect(LoadoutMcpServer.safeParse({ name: "x", command: "npx foo\nrm -rf /", args: [] }).success).toBe(false);
    expect(LoadoutMcpServer.safeParse({ name: "Pitwall", command: "node", args: [] }).success).toBe(false);
    expect(LoadoutMcpServer.safeParse({ name: "a b", command: "node", args: [] }).success).toBe(false);
  });

  it("rejects two skills or two servers with one name, and permissions a tool does not have", () => {
    expect(Loadout.safeParse({ ...emptyLoadout, skills: [skill, skill] }).success).toBe(false);
    const server = { name: "one", command: "node", args: [] };
    expect(Loadout.safeParse({ ...emptyLoadout, mcpServers: [server, { ...server, name: "ONE" }] }).success).toBe(false);
    const defaults = { ...emptyLoadout.defaults, claude: { permissions: "workspace-write" } };
    expect(Loadout.safeParse({ ...emptyLoadout, defaults }).success).toBe(false);
  });

  it("restores only items the daemon writes", () => {
    const apply = (restore: unknown) => parseDashboardMessage({ type: "loadout.apply", seq: 1, loadout: emptyLoadout, restore });
    expect(apply(["instructions", "skill:pdf"]).ok).toBe(true);
    expect(apply(["mcp:playwright"]).ok).toBe(false);
    expect(apply(["skill:../x"]).ok).toBe(false);
  });
});
