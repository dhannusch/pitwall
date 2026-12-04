import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { Loadout, Tool } from "@pitwall/protocol";
import type { JobSetup } from "../drivers/driver.ts";
import { instructionFiles, packageDir } from "./apply.ts";

/** Each tool's own flag value for each permission choice. */
export const permissionFlags = {
  claude: { bypass: "bypassPermissions", "read-only": "dontAsk" },
  codex: { "workspace-write": "workspace-write", "read-only": "read-only", "full-access": "danger-full-access" },
} as const;

const SetupFile = z.object({
  instructions: z.object({ file: z.string(), text: z.string() }).optional(),
  plugin: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  permissions: z.string().optional(),
  mcpServers: z.array(z.object({ name: z.string(), command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()) })),
  /** Package folders (`skills/<id>`) this job links to. They stay until the job can no longer run. */
  packages: z.array(z.string()),
});
export type PinnedSetup = z.infer<typeof SetupFile>;

const setupPath = (jobDir: string) => join(jobDir, "loadout", "setup.json");

/** The setup a job already pinned, if any. */
export function readSetup(jobDir: string): PinnedSetup | undefined {
  const file = setupPath(jobDir);
  return existsSync(file) ? SetupFile.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;
}

/**
 * Pins what the loadout gives a job: a copy of the instructions file as it is on disk now, links to
 * the installed packages, and the MCP servers and defaults. A resumed job reads the same pin. Built in
 * a temporary folder and renamed into place, so a crash leaves either nothing or a whole pin.
 */
export async function pinSetup(root: string, jobDir: string, tool: Tool, loadout: Loadout): Promise<JobSetup> {
  const pinned = readSetup(jobDir);
  if (pinned) return pinned;
  const dir = join(jobDir, "loadout");
  for (const name of readdirSync(jobDir).filter((n) => n.startsWith("loadout.tmp-"))) await rm(join(jobDir, name), { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
  const temp = join(jobDir, `loadout.tmp-${randomBytes(4).toString("hex")}`);
  await mkdir(temp, { recursive: true });

  const source = join(root, ...instructionFiles[tool].split("/"));
  let instructions: PinnedSetup["instructions"];
  if (loadout.instructions && existsSync(source)) {
    const text = readFileSync(source, "utf8");
    await writeFile(join(temp, basename(source)), text);
    instructions = { file: join(dir, basename(source)), text };
  }

  const packages = loadout.skills.filter((skill) => lstatSync(join(root, packageDir(skill)), { throwIfNoEntry: false })?.isDirectory());
  for (const skill of packages) {
    await mkdir(join(temp, "plugin", "skills"), { recursive: true });
    await symlink(join(root, packageDir(skill)), join(temp, "plugin", "skills", skill.name));
  }
  if (packages.length) {
    await mkdir(join(temp, "plugin", ".claude-plugin"), { recursive: true });
    const manifest = { name: "pitwall", version: `${loadout.revision}.0.0`, description: "Skills from the Pitwall loadout" };
    await writeFile(join(temp, "plugin", ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
  }

  const defaults = loadout.defaults[tool];
  const flags: Readonly<Record<string, string>> = permissionFlags[tool];
  const setup: PinnedSetup = {
    ...(instructions ? { instructions } : {}),
    ...(packages.length ? { plugin: join(dir, "plugin") } : {}),
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.effort ? { effort: defaults.effort } : {}),
    permissions: flags[defaults.permissions],
    mcpServers: loadout.mcpServers.map(({ name, command, args }) => ({ name, command, args, env: {} })),
    packages: packages.map(packageDir),
  };
  await writeFile(join(temp, "setup.json"), JSON.stringify(setup));
  await rename(temp, dir);
  return setup;
}
