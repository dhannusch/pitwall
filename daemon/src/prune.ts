import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { JobId } from "@pitwall/protocol";
import { z } from "zod";
import { PitwallError, type RequestOf } from "./cli/wire.ts";
import { workerEnv, WORKER_ENV_ALLOW } from "./drivers/env.ts";
import type { Folder } from "./jobs.ts";

const exec = promisify(execFile);
const dayMs = 86_400_000;
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const Removal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("scratch") }),
  z.object({ kind: z.literal("git"), common: z.string(), tip: oid.nullable() }),
]);
type Removal = z.infer<typeof Removal>;
const Marker = z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending"), removal: Removal }),
  z.object({ state: z.literal("pruned") }),
]);

export type PruneOutcome =
  | { reason: string }
  | { branch: string | null; deletedBranch: boolean };

const markerFile = (root: string) => join(root, "pruned.json");

export function requireRunFolder(root: string): void {
  if (existsSync(markerFile(root))) {
    throw new PitwallError("folder_pruned", "this job's working folder was removed by pitwall prune; start a new job");
  }
}

async function stat(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function mark(root: string, marker: z.infer<typeof Marker>): Promise<void> {
  const file = markerFile(root);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(marker), { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function gitRunner() {
  const env = workerEnv({ ...process.env, [WORKER_ENV_ALLOW]: undefined }, []);
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return async (cwd: string, args: string[]) => {
    const { stdout } = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
      timeout: 15_000, killSignal: "SIGKILL",
    });
    return stdout.replace(/\r?\n$/, "");
  };
}

type Git = ReturnType<typeof gitRunner>;

async function branchTip(git: Git, cwd: string, repo: string[], branch: string): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  const output = await git(cwd, [...repo, "for-each-ref", "--format=%(objectname) %(refname)", ref]);
  const match = output.split("\n").find((line) => line.endsWith(` ${ref}`));
  return match === undefined ? null : oid.parse(match.split(" ")[0]);
}

async function inspect(git: Git, work: string, branch: string, base: string, force: boolean): Promise<Removal | { reason: string }> {
  if (await realpath(await git(work, ["rev-parse", "--show-toplevel"])) !== await realpath(work)) {
    return { reason: "worktree path does not match job folder" };
  }
  const common = await realpath(await git(work, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  if (common === await realpath(await git(work, ["rev-parse", "--absolute-git-dir"]))) {
    return { reason: "job folder is not a linked worktree" };
  }
  const tip = await branchTip(git, work, [], branch);
  if (!force) {
    const status = await git(work, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
    if (status) return { reason: "uncommitted or untracked changes" };
    const head = oid.parse(await git(work, ["rev-parse", "--verify", "HEAD"]));
    const baseExclusion = `^${oid.parse(base)}`;
    for (const commit of new Set([head, tip ?? head])) {
      const extra = await git(work, ["rev-list", "--max-count=1", commit, baseExclusion, "--"]);
      if (extra && !await git(work, ["for-each-ref", `--contains=${commit}`, "refs/remotes/"])) {
        return { reason: "unpushed commits" };
      }
    }
  }
  return { kind: "git", common, tip };
}

export async function pruneFolder({ id, root, folder, newestEvent, now, options }: {
  id: JobId;
  root: string;
  folder: () => Promise<Folder | undefined>;
  newestEvent: () => number | undefined;
  now: Date;
  options: RequestOf<"prune">;
}): Promise<PruneOutcome> {
  try {
    const rootStat = await stat(root);
    if (!rootStat) return { reason: "no work folder" };
    if (!rootStat.isDirectory()) return { reason: "invalid job folder" };

    const file = markerFile(root);
    const marker = await stat(file) ? Marker.parse(JSON.parse(await readFile(file, "utf8"))) : undefined;
    if (marker?.state === "pruned") return { reason: "already pruned" };

    const work = join(root, "work");
    const workStat = await stat(work);
    if (workStat && !workStat.isDirectory()) return { reason: "invalid work folder" };
    if (!workStat && !marker) return { reason: "no work folder" };

    const saved = await folder();
    if (!saved) return { reason: "missing job folder record" };
    const { branch } = saved;
    if (branch !== undefined && branch !== `pitwall/${id}`) return { reason: "branch does not match job id" };

    const age = newestEvent() ?? workStat?.mtimeMs;
    if (options.olderThan > 0 && age !== undefined && now.getTime() - age <= options.olderThan * dayMs) {
      return { reason: "job is too recent" };
    }

    const git = gitRunner();
    if (workStat && branch === undefined && !options.force) return { reason: "scratch folder requires --force" };
    const removal: Removal | { reason: string } | undefined = !workStat
      ? marker?.removal
      : branch === undefined ? { kind: "scratch" } : await inspect(git, work, branch, saved.base, options.force);
    if (!removal) return { reason: "no work folder" };
    if ("reason" in removal) return removal;

    let deletedBranch = false;
    if (removal.kind === "git" && branch !== undefined) {
      const { common, tip } = removal;
      const repo = ["--git-dir", common];
      const cwd = dirname(common);
      const current = await branchTip(git, cwd, repo, branch);
      if (workStat && current !== tip) return { reason: "job branch changed during prune" };
      deletedBranch = current !== null && current === tip;
      if (options.yes) {
        await mark(root, { state: "pending", removal });
        if (workStat) await git(cwd, [...repo, "worktree", "remove", "--force", work]);
        await git(cwd, [...repo, "worktree", "prune"]);
        deletedBranch = deletedBranch && await branchTip(git, cwd, repo, branch) === tip;
        if (deletedBranch) await git(cwd, [...repo, "branch", "-D", "--", branch]);
      }
    } else if (options.yes) {
      await mark(root, { state: "pending", removal });
    }

    if (options.yes) {
      await rm(work, { recursive: true, force: true });
      await mark(root, { state: "pruned" });
    }
    return { branch: branch ?? null, deletedBranch };
  } catch {
    return { reason: "could not inspect or remove job folder" };
  }
}
