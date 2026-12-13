import { execFile } from "node:child_process";
import { z } from "zod";
import { JobId, JobPr, type Job, type JobState } from "@pitwall/protocol";
import { BaseBranch, PitwallError, type ErrorCode } from "./cli/wire.ts";
import { workerEnv } from "./drivers/env.ts";
import type { Jobs } from "./jobs.ts";

// Publishing runs in the daemon, outside every worker sandbox, with the owner's own git and gh logins.
// It pushes exactly one branch, refs/heads/pitwall/<job>, to origin without force, then opens or finds
// its pull request. Tool output can carry credentials, so errors use fixed messages and never quote it.

export type PublishOptions = { title?: string; body?: string; base?: string; draft?: boolean };

export type PublishWarning = { code: "uncommitted"; message: string };

export type PublishResult = {
  job_id: string;
  branch: string;
  base: string;
  pr_url: string;
  pr_number?: number;
  /** False when an open pull request for the branch already existed. */
  created: boolean;
  pushed: true;
  warnings: PublishWarning[];
};

export type PublishDeps = {
  /** The environment git and gh start from. Agent variables are removed either way. */
  env?: Readonly<Record<string, string | undefined>>;
  git?: string;
  gh?: string;
  timeoutMs?: Partial<Record<"local" | "push" | "gh", number>>;
};

const TIMEOUT_MS = { local: 30_000, push: 120_000, gh: 60_000 };
const TITLE_CHARS = 72;
// A job may be published while it is idle. A turn in progress could still be committing.
const busyStates: readonly JobState[] = ["submitted", "working"];

/** `output` is stdout and stderr together. It is only matched against patterns, never shown. */
type Outcome = { ok: true; stdout: string } | { ok: false; missing: boolean; timedOut: boolean; output: string };

function runTool(bin: string, args: readonly string[], cwd: string, env: Record<string, string>, timeout: number): Promise<Outcome> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env, timeout, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (!error) return resolve({ ok: true, stdout });
      const code = (error as NodeJS.ErrnoException).code;
      resolve({ ok: false, missing: code === "ENOENT", timedOut: error.killed === true || code === "ETIMEDOUT", output: `${stdout ?? ""}\n${stderr ?? ""}` });
    });
  });
}

const fail = (code: ErrorCode, message: string) => new PitwallError(code, message);

/** `host/owner/repo` from an https, ssh or scp-style remote URL, for gh's --repo. Credentials in the URL are dropped. */
export function githubRepo(remote: string): string | undefined {
  const scp = /^[\w.-]+@([\w.-]+):([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote);
  if (scp) return `${scp[1]}/${scp[2]}/${scp[3]}`;
  try {
    const url = new URL(remote);
    if (!["https:", "http:", "ssh:", "git+ssh:"].includes(url.protocol)) return undefined;
    const parts = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
    return parts ? `${url.hostname}/${parts[1]}/${parts[2]}` : undefined;
  } catch {
    return undefined;
  }
}

/** The default title: the task's first line, with spaces collapsed, at most 72 characters. */
export function defaultTitle(task: string): string {
  const line = task.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "Pitwall job";
  return line.length <= TITLE_CHARS ? line : `${line.slice(0, TITLE_CHARS - 3).trimEnd()}...`;
}

export function defaultBody(job: Job): string {
  const summary = job.result?.summary.trim();
  return `${summary ? `${summary}\n\n` : ""}Opened by Pitwall from job ${job.id}.`;
}

const PrList = z.array(z.object({ url: JobPr.shape.url, number: z.int().positive() }));
const RepoView = z.object({ defaultBranchRef: z.object({ name: z.string().min(1) }) });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function pushFailure(output: string, timedOut: boolean): PitwallError {
  if (timedOut) return fail("push_failed", "git push did not finish in time. Check the connection to origin and try again.");
  if (/\[rejected\]|non-fast-forward|fetch first/.test(output)) {
    return fail("push_failed", "origin refused the push because its copy of the branch has other commits. Pitwall never force-pushes.");
  }
  if (/\[remote rejected\]|protected branch|pre-push hook/i.test(output)) return fail("push_failed", "origin or a hook refused the push.");
  if (/authentication|permission denied|could not read username|terminal prompts disabled|403/i.test(output)) {
    return fail("push_failed", "git could not sign in to origin. Check this computer's git login for that remote.");
  }
  return fail("push_failed", "git push to origin failed. The daemon does not print git's output because it can contain credentials.");
}

/** The steps of one publication. Each throws a coded error, and nothing is pushed until every check passes. */
class Publication {
  readonly #jobs: Jobs;
  readonly #env: Record<string, string>;
  readonly #git: string;
  readonly #gh: string;
  readonly #timeout: typeof TIMEOUT_MS;

  constructor(jobs: Jobs, deps: PublishDeps) {
    this.#jobs = jobs;
    const env = workerEnv(deps.env ?? process.env, []);
    // Never wait on a prompt that nobody can answer.
    this.#env = { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1",
      GIT_SSH_COMMAND: env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes" };
    this.#git = deps.git ?? "git";
    this.#gh = deps.gh ?? "gh";
    this.#timeout = { ...TIMEOUT_MS, ...deps.timeoutMs };
  }

  #gitRun(cwd: string, args: readonly string[], timeout = this.#timeout.local) {
    return runTool(this.#git, args, cwd, this.#env, timeout);
  }

  async #ghRun(cwd: string, args: readonly string[]): Promise<Outcome> {
    const outcome = await runTool(this.#gh, args, cwd, this.#env, this.#timeout.gh);
    if (!outcome.ok && outcome.missing) throw fail("gh_missing", "The GitHub CLI, gh, is not installed on this computer. Install it and sign in with gh auth login.");
    return outcome;
  }

  async run(id: string, options: PublishOptions): Promise<PublishResult> {
    // Every caller, the CLI today and the dashboard later, gets the same checks.
    if (options.base !== undefined && !BaseBranch.safeParse(options.base).success) throw fail("bad_args", "the base needs a branch name without spaces that does not start with -.");
    if (options.title !== undefined && !options.title.trim()) throw fail("bad_args", "the title is empty.");
    const job = this.#jobs.get(id);
    const jobId = JobId.parse(job.id);
    const branch = `pitwall/${jobId}`;
    const folder = job.untracked ? undefined : await this.#jobs.folder(jobId);
    if (!folder?.branch) throw fail("no_branch", `job ${jobId} has no branch to publish. Only jobs started with --dir in a git repo have one.`);
    if (folder.branch !== branch) throw fail("no_branch", `job ${jobId} is on branch ${folder.branch}, not ${branch}. Pitwall publishes only the job's own branch.`);
    if (busyStates.includes(job.state)) throw fail("job_running", `job ${jobId} is ${job.state}. Publish it after its turn ends.`);

    const repo = await this.#mainRepo(folder.workdir, jobId);
    if (!(await this.#gitRun(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).ok) {
      throw fail("no_branch", `branch ${branch} no longer exists in the repo.`);
    }
    const warnings: PublishWarning[] = [];
    const status = await this.#gitRun(folder.workdir, ["status", "--porcelain"]);
    const uncommitted = status.ok && status.stdout.trim() !== "";
    if (uncommitted) warnings.push({ code: "uncommitted", message: "The job's folder has uncommitted changes. They were not pushed. Ask the worker to commit them, then publish again." });
    const count = await this.#gitRun(repo, ["rev-list", "--count", `${folder.base}..refs/heads/${branch}`]);
    if (!count.ok || !/^\d+\s*$/.test(count.stdout)) throw fail("no_branch", `could not compare ${branch} with the commit it started from.`);
    if (Number(count.stdout) === 0) {
      throw fail("no_commits", `branch ${branch} has no commits beyond the commit it started from${uncommitted ? ". Its changes are not committed yet" : ""}. Nothing to publish.`);
    }

    const remote = await this.#gitRun(repo, ["remote", "get-url", "origin"]);
    if (!remote.ok || !remote.stdout.trim()) throw fail("no_remote", "the repo has no remote named origin. Pitwall pushes only to origin.");
    const ghRepo = githubRepo(remote.stdout.trim());
    if (!ghRepo) throw fail("no_remote", "origin is not a GitHub remote URL that gh can open a pull request on.");
    const host = ghRepo.split("/")[0]!;

    await this.#ghRun(repo, ["--version"]);
    if (!(await this.#ghRun(repo, ["auth", "status", "--hostname", host])).ok) {
      throw fail("gh_signed_out", `gh is not signed in to ${host}. The owner signs in with gh auth login, then publishes again.`);
    }
    const base = options.base ?? (await this.#defaultBase(repo, ghRepo));
    if (base === branch) throw fail("bad_args", `the base branch cannot be the job's own branch, ${branch}.`);

    const push = await this.#gitRun(repo, ["push", "--porcelain", "origin", `refs/heads/${branch}:refs/heads/${branch}`], this.#timeout.push);
    if (!push.ok) throw pushFailure(push.output, push.timedOut);

    const existing = await this.#openPr(repo, ghRepo, branch);
    const pr = existing ?? (await this.#create(repo, ghRepo, branch, base, job, options));
    this.#jobs.recordPr(jobId, pr);
    return { job_id: jobId, branch, base, pr_url: pr.url, ...(pr.number === undefined ? {} : { pr_number: pr.number }), created: !existing, pushed: true, warnings };
  }

  /** The main working tree of the repo the job's worktree belongs to. The first entry `git worktree list` prints is always it. */
  async #mainRepo(workdir: string, jobId: string): Promise<string> {
    const list = await this.#gitRun(workdir, ["worktree", "list", "--porcelain"]);
    const main = list.ok ? /^worktree (.+)$/m.exec(list.stdout)?.[1] : undefined;
    if (!main) throw fail("no_branch", `the folder of job ${jobId} is gone, so Pitwall cannot find its repo.`);
    return main;
  }

  async #defaultBase(repo: string, ghRepo: string): Promise<string> {
    const local = await this.#gitRun(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const name = local.ok ? local.stdout.trim().replace(/^origin\//, "") : "";
    if (name) return name;
    const view = await this.#ghRun(repo, ["repo", "view", ghRepo, "--json", "defaultBranchRef"]);
    const parsed = view.ok ? RepoView.safeParse(parseJson(view.stdout)) : undefined;
    if (!parsed?.success) throw fail("pr_failed", "could not find origin's default branch. Pass --base <branch>.");
    return parsed.data.defaultBranchRef.name;
  }

  async #openPr(repo: string, ghRepo: string, branch: string): Promise<JobPr | undefined> {
    const list = await this.#ghRun(repo, ["pr", "list", "--repo", ghRepo, "--head", branch, "--state", "open", "--json", "url,number", "--limit", "1"]);
    if (!list.ok) throw fail("pr_failed", "gh could not list pull requests on origin. The branch is pushed; publish again to retry.");
    const prs = PrList.safeParse(parseJson(list.stdout));
    if (!prs.success) throw fail("pr_failed", "gh returned pull requests Pitwall could not read. The branch is pushed; publish again to retry.");
    return prs.data[0];
  }

  async #create(repo: string, ghRepo: string, branch: string, base: string, job: Job, options: PublishOptions): Promise<JobPr> {
    const title = options.title === undefined ? defaultTitle(job.title ?? job.task) : options.title.replace(/\s+/g, " ").trim();
    const body = options.body ?? defaultBody(job);
    const args = ["pr", "create", "--repo", ghRepo, `--head=${branch}`, `--base=${base}`, `--title=${title}`, `--body=${body}`, ...(options.draft ? ["--draft"] : [])];
    const created = await this.#ghRun(repo, args);
    const url = created.ok ? created.stdout.trim().split("\n").map((l) => l.trim()).reverse().find((l) => /^https?:\/\//.test(l)) : undefined;
    const pr = url === undefined ? undefined : JobPr.safeParse({ url, number: Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined });
    if (pr?.success) return pr.data;
    // Another publication may have opened it first.
    const raced = await this.#openPr(repo, ghRepo, branch).catch(() => undefined);
    if (raced) return raced;
    throw fail("pr_failed", `gh could not open the pull request against ${base}. The branch is pushed; check that the base branch exists, then publish again.`);
  }
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * Pushes a finished job's branch to origin and opens its pull request, or finds the open one.
 * Safe to repeat: the push is never forced and an existing pull request is returned. Publications
 * of the same job run one at a time. The CLI's `pitwall pr` and, later, the dashboard both call this.
 */
export function publishJob(jobs: Jobs, id: string, options: PublishOptions = {}, deps: PublishDeps = {}): Promise<PublishResult> {
  const previous = inFlight.get(id) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => new Publication(jobs, deps).run(id, options));
  inFlight.set(id, next);
  const clear = () => { if (inFlight.get(id) === next) inFlight.delete(id); };
  next.then(clear, clear);
  return next;
}
