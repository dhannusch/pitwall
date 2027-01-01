import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, type Stats } from "node:fs";
import { chmod, cp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ItemKey, Loadout, emptyLoadout, type ItemState, type ItemStatus, type LoadoutSkill, type Tool } from "@pitwall/protocol";
import { fileHash, type PackageFile } from "./package.ts";

const tables = `
  CREATE TABLE IF NOT EXISTS loadout_desired (
    id INTEGER PRIMARY KEY CHECK (id = 1), loadout TEXT NOT NULL, restore TEXT NOT NULL, applied INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS loadout_files (path TEXT PRIMARY KEY, item TEXT NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL) STRICT;
`;

export const tools = ["claude", "codex"] as const satisfies readonly Tool[];
export const instructionFiles: Record<Tool, string> = { claude: "claude/CLAUDE.md", codex: "codex/AGENTS.md" };
export const packageDir = (skill: LoadoutSkill) => "commit" in skill.source
  ? `skills/${skill.name}-${skill.source.commit.slice(0, 7)}-${skill.digest.slice(0, 8)}`
  : `skills/${skill.name}-authored-${skill.digest}`;

/** What the owner asked for, which edited items to overwrite, and the newest revision fully applied. */
export type Desired = { loadout: Loadout; restore: ItemKey[]; applied: number };

/** One thing the daemon keeps on disk: an instructions file for one tool, or a skill package both tools share. */
type Target =
  | { kind: "file"; item: "instructions"; tool: Tool; rel: string; data: Buffer }
  | { kind: "package"; item: ItemKey; skill: LoadoutSkill; rel: string };

/** What is on disk compared with the target. `outdated` is Pitwall's own older text, safe to replace. */
type Found = "synced" | "outdated" | "missing" | "edited";

type FileRecord = { path: string; item: string; hash: string; size: number; mtime: number };
const RecordRow = z.object({ path: z.string(), item: z.string(), hash: z.string(), size: z.number(), mtime: z.number() });
const DesiredRow = z.object({ loadout: z.string(), restore: z.string(), applied: z.number() });

export type ApplyOptions = {
  /** `<pitwall home>/loadout`. Everything here is Pitwall's. */
  root: string;
  db: DatabaseSync;
  /** Downloads, checks and returns a skill's files. Throws when the package fails a check or its digest. */
  fetchPackage: (skill: LoadoutSkill) => Promise<PackageFile[]>;
  /** Package folders (`skills/<id>`) that a job still uses. */
  held: () => ReadonlySet<string>;
  /** Called at each durable step. Tests throw from it to crash an apply at that point. */
  step?: (name: string) => void;
};

export const shortPath = (path: string) => {
  const home = homedir();
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
};

function targets(loadout: Loadout): Target[] {
  const files: Target[] = loadout.instructions
    ? tools.map((tool) => ({ kind: "file", item: "instructions", tool, rel: instructionFiles[tool], data: Buffer.from(loadout.instructions) }))
    : [];
  return [...files, ...loadout.skills.map((skill): Target => ({ kind: "package", item: `skill:${skill.name}`, skill, rel: packageDir(skill) }))];
}

const lstat = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/** The file at `path` as a package file, or undefined when it is missing or a folder. */
function readEntry(path: string, stat = lstat(path)): Pick<PackageFile, "kind" | "data"> | undefined {
  if (!stat || stat.isDirectory()) return undefined;
  if (stat.isSymbolicLink()) return { kind: "link", data: Buffer.from(readlinkSync(path)) };
  return { kind: stat.mode & 0o111 ? "exec" : "file", data: readFileSync(path) };
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path, base) : [relative(base, path).split(sep).join("/")];
  });
}

/** Converges `<root>` to the desired loadout. Every step reads disk and the recorded hashes first, so it can run again from anywhere. */
export class Applier {
  readonly #o: ApplyOptions;

  constructor(options: ApplyOptions) {
    this.#o = options;
    options.db.exec(tables);
  }

  desired(): Desired {
    const row = DesiredRow.optional().parse(this.#o.db.prepare("SELECT loadout, restore, applied FROM loadout_desired").get());
    if (!row) return { loadout: emptyLoadout, restore: [], applied: 0 };
    const loadout = Loadout.parse(JSON.parse(row.loadout));
    // Revision zero caches the dashboard's original defaults. Owner saves start at one.
    if (loadout.revision === 0) loadout.defaults.claude.permissions = emptyLoadout.defaults.claude.permissions;
    return { loadout, restore: z.array(ItemKey).parse(JSON.parse(row.restore)), applied: row.applied };
  }

  /** Records a new desired revision. An older revision than the one held is stale and changes nothing. */
  accept(loadout: Loadout, restore: readonly ItemKey[]): boolean {
    const current = this.desired();
    if (loadout.revision < current.loadout.revision) return false;
    if (loadout.revision === current.loadout.revision && current.loadout.revision > 0) return true;
    this.#o.db
      .prepare("INSERT INTO loadout_desired (id, loadout, restore, applied) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET loadout = excluded.loadout, restore = excluded.restore")
      .run(JSON.stringify(loadout), JSON.stringify(restore), current.applied);
    return true;
  }

  /** Each item's state per tool, read from disk without writing. */
  inspect(): ItemStatus[] {
    const { loadout, applied } = this.desired();
    const pending = applied < loadout.revision;
    return targets(loadout).flatMap((target) => this.#report(target, this.#found(target), pending));
  }

  /** Writes only what differs, leaves edited items alone unless the owner chose to restore them, then removes what is no longer wanted. */
  async apply(progress: (done: number, total: number, items: ItemStatus[]) => void = () => {}): Promise<ItemStatus[]> {
    const desired = this.desired();
    await this.#sweep();
    const plan = targets(desired.loadout);
    const done: ItemStatus[] = [];
    let failed = false;
    for (const [index, target] of plan.entries()) {
      progress(index, plan.length, [...done, ...plan.slice(index).flatMap((t) => this.#report(t, this.#found(t), true))]);
      try {
        done.push(...(await this.#converge(target, desired.restore.includes(target.item))));
      } catch (error) {
        if (error instanceof Crash) throw error;
        failed = true;
        done.push(...this.#report(target, "missing", false, error instanceof Error ? error.message : String(error)));
      }
    }
    await this.#removeUnwanted(desired.loadout);
    // Clear the empty work folders now, so the next apply of the same loadout finds nothing to change.
    await this.#sweep();
    if (!failed) this.#o.db.prepare("UPDATE loadout_desired SET applied = ? WHERE id = 1").run(desired.loadout.revision);
    progress(plan.length, plan.length, done);
    return done;
  }

  #abs(rel: string) {
    return join(this.#o.root, ...rel.split("/"));
  }

  #step(name: string) {
    this.#o.step?.(name);
  }

  #records(prefix: string): Map<string, FileRecord> {
    const rows = this.#o.db.prepare("SELECT path, item, hash, size, mtime FROM loadout_files WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(prefix, `${prefix.replace(/[\\%_]/g, "\\$&")}/%`);
    return new Map(rows.map((row) => RecordRow.parse(row)).map((r) => [r.path, r]));
  }

  /** Records what Pitwall wrote at `rel`, taking size and time from `from` when the file is still staged. */
  #record(rel: string, item: string, hash: string, from = this.#abs(rel)) {
    const stat = lstatSync(from);
    this.#o.db
      .prepare("INSERT INTO loadout_files (path, item, hash, size, mtime) VALUES (?, ?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET item = excluded.item, hash = excluded.hash, size = excluded.size, mtime = excluded.mtime")
      .run(rel, item, hash, stat.size, stat.mtimeMs);
  }

  /** The hash of what is on disk, trusting the record when size and modification time match it. */
  #hashOnDisk(rel: string, record: FileRecord | undefined): string | undefined {
    const path = this.#abs(rel);
    const stat = lstat(path);
    if (!stat || stat.isDirectory()) return undefined;
    if (record && !stat.isSymbolicLink() && stat.size === record.size && stat.mtimeMs === record.mtime) return record.hash;
    const entry = readEntry(path, stat);
    return entry && fileHash(entry);
  }

  #found(target: Target): Found {
    if (target.kind === "file") {
      const record = this.#records(target.rel).get(target.rel);
      const current = this.#hashOnDisk(target.rel, record);
      if (current === undefined) return "missing";
      if (current === fileHash({ kind: "file", data: target.data })) return "synced";
      return record && current === record.hash ? "outdated" : "edited";
    }
    const dir = this.#abs(target.rel);
    if (!lstat(dir)?.isDirectory()) return "missing";
    const records = this.#records(target.rel);
    if (records.size === 0) return "edited";
    const onDisk = new Set(walk(dir).map((path) => `${target.rel}/${path}`));
    for (const path of onDisk) {
      const record = records.get(path);
      if (!record || this.#hashOnDisk(path, record) !== record.hash) return "edited";
    }
    return [...records.keys()].every((path) => onDisk.has(path)) ? "synced" : "missing";
  }

  #report(target: Target, found: Found, pending: boolean, error?: string): ItemStatus[] {
    const state: ItemState = error ? "failed" : found === "synced" ? "synced" : found === "edited" ? "edited" : pending ? "applying" : "missing";
    const path = shortPath(this.#abs(target.rel));
    const base = { item: target.item, state, path, ...(error ? { detail: error.slice(0, 500) } : {}) };
    if (target.kind === "package") return tools.map((tool) => ({ ...base, tool }));
    const text = state === "edited" ? readEntry(this.#abs(target.rel))?.data.toString("utf8").slice(0, 32_000) : undefined;
    return [{ ...base, tool: target.tool, ...(text === undefined ? {} : { text }) }];
  }

  async #converge(target: Target, restore: boolean): Promise<ItemStatus[]> {
    const found = this.#found(target);
    if (found === "edited" && !restore) return this.#report(target, found, false);
    if (found !== "synced") {
      if (found === "edited") await this.#backup(target);
      if (target.kind === "file") await this.#writeFile(target);
      else await this.#installPackage(target);
    } else if (target.kind === "file") {
      // Adopt a file that already holds the desired text, such as the text the owner chose to keep.
      const hash = fileHash({ kind: "file", data: target.data });
      if (this.#records(target.rel).get(target.rel)?.hash !== hash) this.#record(target.rel, target.item, hash);
    }
    this.#doneRestoring(target.item);
    return this.#report(target, this.#found(target), false);
  }

  async #writeFile(target: Extract<Target, { kind: "file" }>) {
    const path = this.#abs(target.rel);
    const before = this.#hashOnDisk(target.rel, undefined);
    await mkdir(dirname(path), { recursive: true });
    const temp = join(dirname(path), `.${target.rel.split("/").pop()}.pitwall-${randomBytes(4).toString("hex")}`);
    this.#step("file:temp");
    await writeFile(temp, target.data, { mode: 0o644 });
    this.#step("file:written");
    // A hand edit that landed while this apply ran wins: leave it for review.
    if (this.#hashOnDisk(target.rel, undefined) !== before) {
      await rm(temp, { force: true });
      return;
    }
    await rename(temp, path);
    this.#step("file:renamed");
    this.#record(target.rel, target.item, fileHash({ kind: "file", data: target.data }));
    this.#step("file:recorded");
  }

  async #installPackage(target: Extract<Target, { kind: "package" }>) {
    const files = await this.#o.fetchPackage(target.skill);
    this.#step("package:fetched");
    const staging = join(this.#o.root, ".staging", `${target.skill.name}-${randomBytes(4).toString("hex")}`);
    for (const file of files) {
      const path = join(staging, ...file.path.split("/"));
      await mkdir(dirname(path), { recursive: true });
      if (file.kind === "link") await symlink(file.data.toString(), path);
      else {
        await writeFile(path, file.data, { flag: "wx" });
        await chmod(path, file.kind === "exec" ? 0o755 : 0o644);
      }
    }
    this.#step("package:staged");
    const dir = this.#abs(target.rel);
    if (existsSync(dir)) {
      await this.#trash(dir);
      this.#step("package:cleared");
    }
    // Recorded before the rename, so a package folder in place always has its hashes. A crash in
    // between leaves no folder, which the next apply installs again.
    this.#o.db.exec("BEGIN IMMEDIATE");
    try {
      this.#forget(target.rel);
      for (const file of files) this.#record(`${target.rel}/${file.path}`, target.item, fileHash(file), join(staging, ...file.path.split("/")));
      this.#o.db.exec("COMMIT");
    } catch (error) {
      this.#o.db.exec("ROLLBACK");
      throw error;
    }
    this.#step("package:recorded");
    await mkdir(dirname(dir), { recursive: true });
    await rename(staging, dir);
    this.#step("package:renamed");
  }

  /** Keeps a copy of an edited item in `backups/` before the owner's restore replaces it. */
  async #backup(target: Target) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const name = target.kind === "file" ? `${target.tool}-${target.rel.split("/").pop()}` : target.rel.split("/").pop()!;
    const to = join(this.#o.root, "backups", `${stamp}-${name}`);
    await mkdir(dirname(to), { recursive: true });
    await cp(this.#abs(target.rel), to, { recursive: true, verbatimSymlinks: true });
    this.#step("backup");
  }

  #doneRestoring(item: ItemKey) {
    const { restore } = this.desired();
    if (!restore.includes(item)) return;
    this.#o.db.prepare("UPDATE loadout_desired SET restore = ? WHERE id = 1").run(JSON.stringify(restore.filter((r) => r !== item)));
  }

  #forget(prefix: string) {
    this.#o.db.prepare("DELETE FROM loadout_files WHERE path = ? OR path LIKE ? ESCAPE '\\'").run(prefix, `${prefix.replace(/[\\%_]/g, "\\$&")}/%`);
  }

  async #trash(path: string) {
    const trash = join(this.#o.root, ".trash", randomBytes(6).toString("hex"));
    await mkdir(dirname(trash), { recursive: true });
    await rename(path, trash);
    await rm(trash, { recursive: true, force: true });
  }

  /** Clears what an interrupted apply left behind: staging folders, trash and temporary files. */
  async #sweep() {
    await rm(join(this.#o.root, ".staging"), { recursive: true, force: true });
    await rm(join(this.#o.root, ".trash"), { recursive: true, force: true });
    for (const tool of tools) {
      const dir = dirname(this.#abs(instructionFiles[tool]));
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        if (/^\..+\.pitwall-[0-9a-f]{8}$/.test(name)) await rm(join(dir, name), { force: true });
      }
    }
  }

  /** Removes packages nobody wants or uses, and unedited instructions files once the instructions are empty. */
  async #removeUnwanted(loadout: Loadout) {
    const wanted = new Set(loadout.skills.map(packageDir));
    const held = this.#o.held();
    const skills = this.#abs("skills");
    for (const name of existsSync(skills) ? readdirSync(skills) : []) {
      const rel = `skills/${name}`;
      if (wanted.has(rel) || held.has(rel)) continue;
      // Forget first: a folder without records is still removed here on the next run.
      this.#forget(rel);
      this.#step("package:forgotten");
      await this.#trash(this.#abs(rel));
      this.#step("package:removed");
    }
    if (loadout.instructions) return;
    for (const tool of tools) {
      const rel = instructionFiles[tool];
      const record = this.#records(rel).get(rel);
      if (!record) continue;
      if (this.#hashOnDisk(rel, record) === record.hash) await rm(this.#abs(rel), { force: true });
      this.#forget(rel);
    }
  }
}

/** Thrown by a test's `step` hook to stop an apply the way a crash would. */
export class Crash extends Error {}
