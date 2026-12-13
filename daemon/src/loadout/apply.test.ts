import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { emptyLoadout, type ItemKey, type Loadout, type LoadoutSkill } from "@pitwall/protocol";
import { Applier, Crash, packageDir } from "./apply.ts";
import { packageDigest, type PackageFile } from "./package.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const files = (name: string, body: string): PackageFile[] => [
  { path: "SKILL.md", kind: "file", data: Buffer.from(`---\nname: ${name}\ndescription: ${body}\n---\n${body}\n`) },
  { path: "scripts/run.sh", kind: "exec", data: Buffer.from("echo never run by pitwall\n") },
  { path: "docs/guide.md", kind: "file", data: Buffer.from(`# ${name}\n`) },
  { path: "docs/latest.md", kind: "link", data: Buffer.from("guide.md") },
];
const packages = new Map<string, PackageFile[]>();
function skill(name: string, body: string, commit = "c".repeat(40)): LoadoutSkill {
  const pkg = files(name, body);
  const digest = packageDigest(pkg);
  packages.set(digest, pkg);
  return { name, description: body, source: { repo: "acme/skills", path: `skills/${name}`, commit }, digest, files: pkg.length, bytes: 1 };
}

const alpha = skill("alpha", "first");
const beta = skill("beta", "second");
const gamma = skill("gamma", "third");
const v1: Loadout = { ...emptyLoadout, revision: 1, instructions: "Run the checks.\nSay what changed.\n", skills: [alpha, beta] };
const v2: Loadout = { ...v1, revision: 2, instructions: "Run the checks.\nKeep replies short.\n", skills: [alpha, gamma] };

type World = { root: string; dbPath: string; fetched: string[]; held: Set<string> };
function world(): World {
  const base = mkdtempSync(join(tmpdir(), "pitwall-loadout-"));
  dirs.push(base);
  return { root: join(base, "loadout"), dbPath: join(base, "store.db"), fetched: [], held: new Set() };
}

function applier(w: World, step?: (name: string) => void): Applier {
  return new Applier({
    root: w.root,
    db: new DatabaseSync(w.dbPath),
    held: () => w.held,
    step,
    fetchPackage: async (s) => {
      w.fetched.push(s.name);
      return packages.get(s.digest)!;
    },
  });
}

it("replaces the old revision-zero default but keeps saved bypass across restarts", () => {
  const w = world();
  const defaults = { ...emptyLoadout.defaults, claude: { permissions: "bypass" as const } };
  applier(w).accept({ ...emptyLoadout, defaults }, []);
  expect(applier(w).desired().loadout.defaults.claude.permissions).toBe("read-only");
  applier(w).accept({ ...emptyLoadout, revision: 1, defaults }, []);
  expect(applier(w).desired().loadout.defaults.claude.permissions).toBe("bypass");
});

async function save(w: World, loadout: Loadout, restore: ItemKey[] = [], step?: (name: string) => void) {
  const a = applier(w, step);
  a.accept(loadout, restore);
  return a.apply();
}

/** Every file Pitwall keeps, with content, plus the recorded hashes. Backups are left out. */
function snapshot(w: World) {
  const tree: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(w.root, path).split(sep).join("/");
      if (rel === "backups") continue;
      if (entry.isDirectory()) {
        tree[`${rel}/`] = "dir";
        walk(path);
      }
      else tree[rel] = entry.isSymbolicLink() ? `-> ${readlinkSync(path)}` : `${lstatSync(path).mode & 0o777}:${readFileSync(path, "utf8")}`;
    }
  };
  if (existsSync(w.root)) walk(w.root);
  const db = new DatabaseSync(w.dbPath);
  const records = db.prepare("SELECT path, item, hash FROM loadout_files ORDER BY path").all();
  const desired = db.prepare("SELECT restore, applied FROM loadout_desired").all();
  db.close();
  return { tree, records, desired };
}

const states = (items: { item: string; tool: string; state: string }[]) =>
  Object.fromEntries(items.map((i) => [`${i.item}/${i.tool}`, i.state]));

describe("loadout apply", () => {
  it("writes the instructions for both tools and one stored copy of each package", async () => {
    const w = world();
    const items = await save(w, v1);
    expect(states(items)).toEqual({
      "instructions/claude": "synced", "instructions/codex": "synced",
      "skill:alpha/claude": "synced", "skill:alpha/codex": "synced", "skill:beta/claude": "synced", "skill:beta/codex": "synced",
    });
    const { tree } = snapshot(w);
    expect(tree["claude/CLAUDE.md"]).toBe(`420:${v1.instructions}`);
    expect(tree["codex/AGENTS.md"]).toBe(`420:${v1.instructions}`);
    expect(tree[`${packageDir(alpha)}/scripts/run.sh`]).toMatch(/^493:/);
    expect(tree[`${packageDir(alpha)}/docs/latest.md`]).toBe("-> guide.md");
    expect(w.fetched).toEqual(["alpha", "beta"]);
  });

  it("changes nothing when the same loadout is applied twice", async () => {
    const w = world();
    await save(w, v1);
    const before = snapshot(w);
    const mtime = lstatSync(join(w.root, "codex/AGENTS.md")).mtimeMs;
    const steps: string[] = [];
    w.fetched.length = 0;
    await save(w, v1, [], (name) => steps.push(name));
    expect(steps).toEqual([]);
    expect(w.fetched).toEqual([]);
    expect(snapshot(w)).toEqual(before);
    expect(lstatSync(join(w.root, "codex/AGENTS.md")).mtimeMs).toBe(mtime);
  });

  for (const [name, from] of [["a first install", undefined], ["an update", v1]] as const) {
    it(`converges after a crash at every step of ${name}`, async () => {
      const clean = world();
      if (from) await save(clean, from);
      const steps: string[] = [];
      await save(clean, v2, [], (step) => steps.push(step));
      const expected = snapshot(clean);
      expect(steps.length).toBeGreaterThan(8);

      for (let crashAt = 1; crashAt <= steps.length; crashAt++) {
        const w = world();
        if (from) await save(w, from);
        let count = 0;
        const crash = () => { if (++count === crashAt) throw new Crash(`crash at ${steps[crashAt - 1]}`); };
        await expect(save(w, v2, [], crash), `crash ${crashAt}`).rejects.toThrow(Crash);
        await applier(w).apply();
        expect(snapshot(w), `after a crash at step ${crashAt} (${steps[crashAt - 1]})`).toEqual(expected);
      }
    });
  }

  it("leaves a hand edit alone, reports it with its text, and restores it only when asked", async () => {
    const w = world();
    await save(w, v1);
    const agents = join(w.root, "codex/AGENTS.md");
    const edited = `${v1.instructions}Keep replies under 200 words.\n`;
    writeFileSync(agents, edited);

    const report = applier(w).inspect();
    expect(states(report)["instructions/codex"]).toBe("edited");
    expect(states(report)["instructions/claude"]).toBe("synced");
    expect(report.find((i) => i.tool === "codex" && i.item === "instructions")?.text).toBe(edited);

    await applier(w).apply();
    expect(readFileSync(agents, "utf8")).toBe(edited);

    const items = await save(w, { ...v1, revision: 2 }, ["instructions"]);
    expect(readFileSync(agents, "utf8")).toBe(v1.instructions);
    expect(states(items)["instructions/codex"]).toBe("synced");
    const backups = readdirSync(join(w.root, "backups"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(w.root, "backups", backups[0]!), "utf8")).toBe(edited);
    expect(snapshot(w).desired).toEqual([{ restore: "[]", applied: 2 }]);
  });

  it("keeps an edit for both tools without rewriting the edited file", async () => {
    const w = world();
    await save(w, v1);
    const edited = `${v1.instructions}Keep replies under 200 words.\n`;
    writeFileSync(join(w.root, "codex/AGENTS.md"), edited);
    const mtime = lstatSync(join(w.root, "codex/AGENTS.md")).mtimeMs;
    const items = await save(w, { ...v1, revision: 2, instructions: edited });
    expect(states(items)["instructions/codex"]).toBe("synced");
    expect(states(items)["instructions/claude"]).toBe("synced");
    expect(readFileSync(join(w.root, "claude/CLAUDE.md"), "utf8")).toBe(edited);
    expect(lstatSync(join(w.root, "codex/AGENTS.md")).mtimeMs).toBe(mtime);
    expect(applier(w).inspect().every((i) => i.state === "synced")).toBe(true);
  });

  it("pauses an edited package and repairs one that lost a file", async () => {
    const w = world();
    await save(w, v1);
    const alphaDir = join(w.root, packageDir(alpha));
    writeFileSync(join(alphaDir, "docs/guide.md"), "# changed by hand\n");
    expect(states(applier(w).inspect())["skill:alpha/codex"]).toBe("edited");
    await applier(w).apply();
    expect(readFileSync(join(alphaDir, "docs/guide.md"), "utf8")).toBe("# changed by hand\n");

    unlinkSync(join(w.root, packageDir(beta), "SKILL.md"));
    expect(states(applier(w).inspect())["skill:beta/claude"]).toBe("missing");
    await applier(w).apply();
    expect(existsSync(join(w.root, packageDir(beta), "SKILL.md"))).toBe(true);
    expect(states(applier(w).inspect())["skill:beta/claude"]).toBe("synced");
  });

  it("ignores a stale revision", async () => {
    const w = world();
    await save(w, v2);
    const a = applier(w);
    expect(a.accept(v1, [])).toBe(false);
    expect(a.desired().loadout.revision).toBe(2);
  });

  it("removes a dropped package only once no job holds it, and unedited instructions once they are emptied", async () => {
    const w = world();
    await save(w, v1);
    w.held.add(packageDir(beta));
    await save(w, { ...v2, instructions: "" });
    expect(existsSync(join(w.root, packageDir(beta)))).toBe(true);
    expect(existsSync(join(w.root, "claude/CLAUDE.md"))).toBe(false);
    w.held.clear();
    await save(w, { ...v2, revision: 3, instructions: "" });
    expect(existsSync(join(w.root, packageDir(beta)))).toBe(false);
    expect(Object.keys(snapshot(w).tree).some((path) => path.startsWith(packageDir(beta)))).toBe(false);
  });

  it("reports a package that fails its checks and does not mark the revision applied", async () => {
    const w = world();
    const a = new Applier({ root: w.root, db: new DatabaseSync(w.dbPath), held: () => new Set(), fetchPackage: async () => { throw new Error("the package is over 5 MB"); } });
    a.accept(v1, []);
    const items = await a.apply();
    expect(items.find((i) => i.item === "skill:alpha")).toMatchObject({ state: "failed", detail: "the package is over 5 MB" });
    expect(states(items)["instructions/claude"]).toBe("synced");
    expect(a.desired().applied).toBe(0);
  });
});
