import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { emptyLoadout, type Loadout } from "@pitwall/protocol";
import { packageDir } from "./apply.ts";
import { pinSetup, readSetup } from "./setup.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const skill = (name: string) => ({
  name, description: "", source: { repo: "acme/skills", path: name, commit: "c".repeat(40) }, digest: "d".repeat(64), files: 1, bytes: 1,
});
const loadout: Loadout = {
  ...emptyLoadout,
  revision: 4,
  instructions: "Run the checks.",
  skills: [skill("alpha"), skill("beta")],
  mcpServers: [{ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"] }],
  defaults: { claude: { model: "opus", permissions: "read-only" }, codex: { effort: "high", permissions: "full-access" } },
};

function computer() {
  const base = mkdtempSync(join(tmpdir(), "pitwall-setup-"));
  dirs.push(base);
  const root = join(base, "loadout");
  mkdirSync(join(root, "claude"), { recursive: true });
  mkdirSync(join(root, "codex"), { recursive: true });
  writeFileSync(join(root, "claude/CLAUDE.md"), "Run the checks.");
  writeFileSync(join(root, "codex/AGENTS.md"), "Run the checks.\nEdited here.");
  mkdirSync(join(root, packageDir(skill("alpha"))), { recursive: true });
  const job = (id: string) => {
    const dir = join(base, "jobs", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return { root, job };
}

describe("job setup", () => {
  it("pins saved Claude bypass even after the default changes", async () => {
    const { root, job } = computer();
    const dir = job("job-1");
    const saved: Loadout = { ...emptyLoadout, revision: 1, defaults: { ...emptyLoadout.defaults, claude: { permissions: "bypass" } } };
    expect((await pinSetup(root, dir, "claude", saved)).permissions).toBe("bypassPermissions");
    expect((await pinSetup(root, dir, "claude", emptyLoadout)).permissions).toBe("bypassPermissions");
    expect((await pinSetup(root, job("job-2"), "claude", emptyLoadout)).permissions).toBe("dontAsk");
  });

  it("pins the instructions on disk, links installed skills and maps each tool's permissions", async () => {
    const { root, job } = computer();
    const claudeJob = job("job-1");
    const claude = await pinSetup(root, claudeJob, "claude", loadout);
    expect(claude).toMatchObject({ model: "opus", permissions: "dontAsk", plugin: join(claudeJob, "loadout/plugin") });
    expect(claude.instructions).toEqual({ file: join(claudeJob, "loadout/CLAUDE.md"), text: "Run the checks." });
    expect(readFileSync(claude.instructions!.file, "utf8")).toBe("Run the checks.");
    expect(readlinkSync(join(claude.plugin!, "skills/alpha"))).toBe(join(root, packageDir(skill("alpha"))));
    expect(existsSync(join(claude.plugin!, "skills/beta"))).toBe(false);
    expect(JSON.parse(readFileSync(join(claude.plugin!, ".claude-plugin/plugin.json"), "utf8"))).toMatchObject({ name: "pitwall" });
    expect(claude.mcpServers).toEqual([{ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"], env: {} }]);

    const codex = await pinSetup(root, job("job-2"), "codex", loadout);
    expect(codex).toMatchObject({ effort: "high", permissions: "danger-full-access" });
    expect(codex.instructions?.text).toBe("Run the checks.\nEdited here.");
    expect(readSetup(job("job-2"))?.packages).toEqual([packageDir(skill("alpha"))]);
  });

  it("gives a resumed job the setup it started with, whatever was saved since", async () => {
    const { root, job } = computer();
    const dir = job("job-1");
    const first = await pinSetup(root, dir, "claude", loadout);
    writeFileSync(join(root, "claude/CLAUDE.md"), "New text.");
    const again = await pinSetup(root, dir, "claude", { ...loadout, revision: 5, skills: [], mcpServers: [], instructions: "New text." });
    expect(again).toEqual(first);
    expect(readFileSync(first.instructions!.file, "utf8")).toBe("Run the checks.");
  });

  it("gives Pitwall's own defaults and nothing else when no loadout was saved", async () => {
    const { root, job } = computer();
    expect(await pinSetup(root, job("job-1"), "codex", emptyLoadout)).toEqual({ permissions: "workspace-write", mcpServers: [], packages: [] });
  });
});
