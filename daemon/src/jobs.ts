import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import {
  AgentId,
  EventId,
  JobId,
  MessageId,
  WorkerId,
  type Event,
  type Job,
  type JobPr,
  type JobResult,
  type JobState,
  type Message,
  type Worker,
  type WorkerLimit,
} from "@pitwall/protocol";
import { allowedDir, type Config } from "./config.ts";
import { joinInstructions, publishGuidance } from "./guidance.ts";
import { PitwallError, type RequestOf } from "./cli/wire.ts";
import type { McpServer, Driver, DriverEvent, JobSetup, TurnOutcome } from "./drivers/driver.ts";
import { DEFAULT_STALL_SECONDS, StallWatch } from "./stall.ts";
import { pruneFolder, requireRunFolder } from "./prune.ts";
import type { ConnectorCaller, JobChange, Store } from "./store/store.ts";
import { applyMove, IllegalMove, type JobMove } from "./store/transitions.ts";

export type Tool = Worker["tool"];
export const tools = ["claude", "codex"] as const satisfies readonly Tool[];

const message = (error: unknown) =>
  (error as { stderr?: unknown }).stderr
    ? String((error as { stderr: unknown }).stderr).trim()
    : error instanceof Error
      ? error.message
      : String(error);

// ---- Picking a worker for `--worker auto`

/** A worker whose known 5-hour used percent is at or above this counts as full. */
const FULL_PERCENT = 80;

// Codex wins ties because each Codex run reports its used percent, which refreshes the reading this rule depends on.
const tieOrder: readonly Tool[] = ["codex", "claude"];

// Tier 0 has known room, tier 1 is unknown (Claude reports no used percent), tier 2 is full.
type Room = { tier: 0 | 1 | 2; used: number };

function usedPercent(worker: Worker, window: WorkerLimit["window"], now: Date): number | undefined {
  const limit = worker.limits.find((l) => l.window === window);
  if (limit?.usedPercent === undefined) return undefined;
  return limit.resetsAt > now ? limit.usedPercent : 0;
}

function roomOf(worker: Worker, now: Date): Room {
  if ((usedPercent(worker, "week", now) ?? 0) >= 100) return { tier: 2, used: 100 };
  const used = usedPercent(worker, "5h", now);
  if (used === undefined) return { tier: 1, used: 0 };
  return { tier: used < FULL_PERCENT ? 0 : 2, used };
}

/**
 * The worker `--worker auto` hires. Workers without a working login are skipped. The rest rank by
 * their 5-hour window: known room under FULL_PERCENT first, least used first, then workers with no
 * used percent, then full ones. A reading whose reset time has passed counts as 0% used, and a
 * weekly window at 100% counts as full.
 */
export function pickWorker(workers: readonly Worker[], now: Date): WorkerId {
  const [best] = workers
    .filter((worker) => worker.login === "ok")
    .map((worker) => ({ worker, room: roomOf(worker, now), tie: tieOrder.indexOf(worker.tool) }))
    .sort((a, b) => a.room.tier - b.room.tier || a.room.used - b.room.used || a.tie - b.tie);
  if (!best) throw new PitwallError("no_worker", "no worker has a working login");
  return best.worker.id;
}

// ---- Job folders

/** Where a job's worker runs, and what its changes are measured against. */
export type Folder = { workdir: string; base: string; branch?: string };
const FolderFile = z.object({ workdir: z.string(), base: z.string(), branch: z.string().optional() });

/** A job's result without the worker's summary. */
export type Changes = Omit<JobResult, "summary">;

const MAX_DIFF_CHARS = 64_000;
const exec = promisify(execFile);

async function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, env, maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

async function repoTop(dir: string): Promise<string> {
  try {
    return (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    throw new PitwallError(
      "not_a_repo",
      `${dir} is not inside a git repo. Run git init there, or leave out --dir to work in a scratch folder.`,
    );
  }
}

async function worktree(top: string, dir: string, work: string, branch: string): Promise<Folder> {
  const base = (await git(top, ["rev-parse", "HEAD"])).trim();
  await git(top, ["worktree", "add", "--quiet", "-b", branch, work, base]);
  const workdir = join(work, relative(top, dir));
  // A folder with no tracked files is not checked out.
  await mkdir(workdir, { recursive: true });
  return { workdir, base, branch };
}

async function scratch(work: string): Promise<Folder> {
  await mkdir(work, { recursive: true });
  await git(work, ["init", "--quiet"]);
  const emptyTree = (await git(work, ["hash-object", "-t", "tree", "/dev/null"])).trim();
  return { workdir: work, base: emptyTree };
}

/** Makes `<jobs>/<id>/work`: a worktree of the repo around `dir`, or a scratch repo when `dir` is undefined. */
async function prepareFolder(jobsDir: string, id: JobId, dir: string | undefined): Promise<Folder> {
  const top = dir === undefined ? undefined : await repoTop(dir);
  const root = join(jobsDir, id);
  const work = join(root, "work");
  await mkdir(root, { recursive: true });
  try {
    const folder = top === undefined || dir === undefined ? await scratch(work) : await worktree(top, dir, work, `pitwall/${id}`);
    const file = join(root, "folder.json");
    await writeFile(`${file}.tmp`, JSON.stringify(folder));
    await rename(`${file}.tmp`, file);
    return folder;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    if (top !== undefined) await git(top, ["worktree", "prune"]).catch(() => {});
    throw new PitwallError("folder_failed", `could not prepare the job folder: ${message(error)}`);
  }
}

async function readFolder(file: string): Promise<Folder | undefined> {
  if (!existsSync(file)) return undefined;
  return FolderFile.parse(JSON.parse(await readFile(file, "utf8")));
}

/** Every file that differs from the folder's base, committed or not, read through a scratch index so the worker's own index is untouched. */
async function collectChanges({ workdir, base, branch }: Folder): Promise<Changes> {
  const top = (await git(workdir, ["rev-parse", "--show-toplevel"])).trim();
  const realIndex = resolve(top, (await git(top, ["rev-parse", "--git-path", "index"])).trim());
  const index = join(tmpdir(), `pitwall-index-${randomUUID()}`);
  try {
    // A copy keeps the stat cache, so `add` rehashes only files that changed.
    if (existsSync(realIndex)) await copyFile(realIndex, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    await git(top, ["add", "--all"], env);
    const names = await git(top, ["diff", "--cached", "--name-only", "-z", base], env);
    const diff = await git(top, ["diff", "--cached", "--no-color", "--no-ext-diff", base], env);
    return {
      files: names.split("\0").filter(Boolean),
      diff:
        diff.length <= MAX_DIFF_CHARS
          ? diff
          : `${diff.slice(0, MAX_DIFF_CHARS)}\n[pitwall: diff cut at ${MAX_DIFF_CHARS} characters. Run git diff ${base} in ${top} for the rest.]\n`,
      branch,
    };
  } finally {
    await rm(index, { force: true });
  }
}

/**
 * The paths a commit and a push of the job's branch write in the main repo's git dir. Codex's workspace-write
 * sandbox keeps every .git directory read-only, even one listed as a writable root, and a worktree's git
 * dir lives in the main repo, so without these a Codex worker cannot commit. A push updates the remote-tracking
 * ref and its reflog, so those folders are made for each remote when missing. Hooks and config stay read-only,
 * so `git push -u` pushes but cannot record the upstream.
 */
async function gitWritableRoots({ workdir, branch }: Folder): Promise<string[]> {
  if (branch === undefined) return [];
  const out = await git(workdir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  const [gitDir, common] = out.trim().split("\n");
  if (gitDir === undefined || common === undefined) return [];
  const refDir = join(...branch.split("/").slice(0, -1));
  const remotes = (await git(workdir, ["remote"])).split("\n").filter((name) => name !== "");
  const tracking = remotes.flatMap((remote) => [join(common, "refs", "remotes", remote, refDir), join(common, "logs", "refs", "remotes", remote, refDir)]);
  await Promise.all(tracking.map((path) => mkdir(path, { recursive: true })));
  return [
    gitDir,
    join(common, "objects"),
    join(common, "refs", "heads", refDir),
    join(common, "logs", "refs", "heads", refDir),
    ...tracking,
  ].filter((path) => existsSync(path));
}

/** The daemon's publishing guidance for a job on a branch, naming the main repo the worktree belongs to. */
async function folderGuidance({ workdir, branch }: Folder): Promise<string | undefined> {
  if (branch === undefined) return undefined;
  const common = (await git(workdir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
  return publishGuidance(branch, basename(common) === ".git" ? dirname(common) : common);
}

/**
 * The setup for one run: the pinned setup, with its instructions replaced by `<jobs>/<id>/instructions.md`.
 * That file holds the loadout's instructions and then the daemon's guidance. It sits outside the worktree
 * and is rewritten on every start and resume, so the pin stays as it was. With neither text, it is removed.
 */
async function runSetup(jobDir: string, setup: JobSetup, folder: Folder | undefined): Promise<JobSetup> {
  const { instructions: pinned, ...rest } = setup;
  const text = joinInstructions(pinned?.text, folder ? await folderGuidance(folder) : undefined);
  const file = join(jobDir, "instructions.md");
  if (text === undefined) {
    await rm(file, { force: true });
    return rest;
  }
  await writeFile(`${file}.tmp`, text);
  await rename(`${file}.tmp`, file);
  return { ...rest, instructions: { file, text } };
}

// ---- The reducer: what each step of a run writes

type TurnEnd = Extract<DriverEvent, { type: "turn-end" }>;

/** What happens to a job's run, in order: the driver's events plus the run's own lifecycle. */
export type JobInput =
  | { type: "started" }
  | { type: "start-failed"; reason: string }
  | Extract<DriverEvent, { type: "activity" | "limits" }>
  | (TurnEnd & { changes: Changes })
  | { type: "exited"; changes: Changes };

/** What the run's process should do next: keep going, wait for a reply, or close. */
export type RunNext = "busy" | "idle" | "done";

/** What a finished turn says about the tool's login: refused, or working. */
export type TurnLogin = "rejected" | "valid";

export type Effect =
  | { kind: "event"; event: Event }
  | { kind: "limits"; worker: WorkerId; limits: readonly WorkerLimit[] }
  | { kind: "job"; change: JobChange }
  | { kind: "run"; next: RunNext }
  | { kind: "login"; reading: TurnLogin };

export type ReduceContext = { now: Date; newId: () => string; sessionId: string | undefined; tool: Tool };

const toolNames: Record<Tool, string> = { claude: "Claude Code", codex: "Codex" };
const signInAgain = (tool: Tool) =>
  `${toolNames[tool]} could not use its sign-in on this computer, so the job did not run. Sign in again from the Pitwall dashboard, then send the job again.`;

const outcomeMoves: Record<TurnOutcome, JobMove> = { completed: "complete", canceled: "cancel", failed: "fail" };
const runningStates: readonly JobState[] = ["submitted", "working", "input-required"];
const settledStates: readonly JobState[] = ["completed", "canceled", "failed", "input-required"];

function legal(job: Job, move: JobMove): JobMove | undefined {
  try {
    applyMove(job, move);
    return move;
  } catch (error) {
    if (error instanceof IllegalMove) return undefined;
    throw error;
  }
}

const runAfter = (state: JobState): RunNext =>
  state === "completed" ? "idle" : runningStates.includes(state) ? "busy" : "done";

type Rule<I extends JobInput> = (job: Job, input: I, ctx: ReduceContext) => Effect[];

const rules: { [T in JobInput["type"]]: Rule<Extract<JobInput, { type: T }>> } = {
  started: (job) => [{ kind: "job", change: { move: legal(job, "start") } }],

  "start-failed": (job, { reason }) => {
    const move = legal(job, "fail");
    const failed: Effect[] = move ? [{ kind: "job", change: { move, result: { summary: reason, files: [] } } }] : [];
    return [...failed, { kind: "run", next: "done" }];
  },

  activity: (job, { at, kind, line, child }, ctx) => [
    // A reply that reaches Claude as a turn ends runs as Claude's next turn, after the job completed.
    ...(job.state === "completed" && child === undefined && kind !== "usage"
      ? [{ kind: "job", change: { move: "resume" } } as const, { kind: "run", next: "busy" } as const]
      : []),
    { kind: "event", event: { id: EventId.parse(ctx.newId()), job: job.id, at, kind, line } },
  ],

  limits: (job, { limits }) => [{ kind: "limits", worker: job.worker, limits }],

  "turn-end": (job, { outcome, text, changes, loginRefused }, ctx) => {
    const move = legal(job, outcomeMoves[outcome]);
    // A refused login fails the job with a reason the hiring agent can act on. The tool's own words stay in the events.
    const summary = loginRefused ? signInAgain(ctx.tool) : text;
    const login: TurnLogin | undefined = loginRefused ? "rejected" : outcome === "completed" ? "valid" : undefined;
    return [
      { kind: "job", change: { move, result: { summary, ...changes } } },
      ...(login ? [{ kind: "login", reading: login } as const] : []),
      { kind: "run", next: job.state === "input-required" && outcome === "completed" ? "idle" : runAfter(move ? applyMove(job, move) : job.state) },
    ];
  },

  exited: (job, { changes }) =>
    job.state === "submitted" || job.state === "working"
      ? [{ kind: "job", change: { move: "fail", result: { summary: "The worker process ended before its turn did.", ...changes } } }]
      : [],
};

/** The store writes and run steps for one input. A session id the driver reports is saved with the first input that carries it. */
export function reduce(job: Job, input: JobInput, ctx: ReduceContext): Effect[] {
  const rule = rules[input.type] as Rule<JobInput>;
  const session: Effect[] =
    ctx.sessionId !== undefined && ctx.sessionId !== job.sessionId ? [{ kind: "job", change: { sessionId: ctx.sessionId } }] : [];
  return [...session, ...rule(job, input, ctx)];
}

// ---- The job lifecycle

export type DriverFactory = (tool: Tool, sandbox: { writableRoots: readonly string[] }) => Driver;

export type JobsOptions = {
  store: Store;
  jobsDir: string;
  dataHome?: string;
  config: () => Config;
  mcpServers?: (job: Job) => readonly McpServer[];
  /** What the loadout gives the job, pinned in its folder on the first run. */
  setup?: (job: Job, tool: Tool, jobDir: string) => Promise<JobSetup>;
  drivers: DriverFactory;
  /** Hears what each finished turn says about its tool's login. */
  onLogin?: (tool: Tool, reading: TurnLogin) => void;
  now?: () => Date;
  idleCloseMs?: number;
  log?: (line: string) => void;
};

const IDLE_CLOSE_MS = 60_000;
const MAX_RECOVERIES = 2;
const STOP_GRACE_MS = 2_000;

const replyPlans: Partial<Record<JobState, { kind: Message["kind"]; move?: JobMove }>> = {
  submitted: { kind: "steer" },
  working: { kind: "steer" },
  "input-required": { kind: "answer", move: "answer" },
  completed: { kind: "steer", move: "resume" },
};

/** One worker process serving one job. A reply after it closed starts a new run that resumes the session. */
class Run {
  readonly driver: Promise<Driver>;
  instance: Driver | undefined;
  readonly watch = new StallWatch();
  // A successful write to a CLI does not confirm the model saw it. Keep the turn's
  // messages across process replacements until the worker finishes the turn.
  pending: string[] = [];
  recoveries = 0;
  stopping = false;
  waitingForExit = false;
  active = true;
  idle: NodeJS.Timeout | undefined;
  constructor(start: (run: Run) => Promise<Driver>) {
    this.driver = start(this);
  }
}

/** Owns every job: creates it, prepares its folder, runs its driver, and turns driver events into store writes. */
export class Jobs {
  readonly #store: Store;
  readonly #jobsDir: string;
  readonly #dataHome: string | undefined;
  readonly #config: () => Config;
  readonly #mcpServers: (job: Job) => readonly McpServer[];
  readonly #setup: NonNullable<JobsOptions["setup"]>;
  readonly #drivers: DriverFactory;
  readonly #onLogin: NonNullable<JobsOptions["onLogin"]>;
  readonly #now: () => Date;
  readonly #idleCloseMs: number;
  readonly #log: (line: string) => void;
  readonly #watchdog: NodeJS.Timeout;
  readonly #runs = new Map<JobId, Run>();
  readonly #closing = new Map<JobId, number>();
  readonly #maintenance = new Map<Tool, Promise<void>>();
  readonly #pruning = new Set<JobId>();
  readonly #folders = new Map<JobId, Folder | undefined>();
  readonly #changed = new EventEmitter().setMaxListeners(0);

  constructor({ store, jobsDir, dataHome, config, mcpServers = () => [], setup = async () => ({ mcpServers: [] }), drivers, onLogin = () => {}, now = () => new Date(), idleCloseMs = IDLE_CLOSE_MS, log = () => {} }: JobsOptions) {
    this.#store = store;
    this.#jobsDir = jobsDir;
    this.#dataHome = dataHome;
    this.#config = config;
    this.#mcpServers = mcpServers;
    this.#setup = setup;
    this.#drivers = drivers;
    this.#onLogin = onLogin;
    this.#now = now;
    this.#idleCloseMs = idleCloseMs;
    this.#log = log;
    this.#watchdog = setInterval(() => {
      try { this.#checkStalls(); }
      catch (error) { this.#log(`stall check failed: ${message(error)}`); }
    }, 15_000).unref();
  }

  /** Closes child processes before the daemon closes its store. Unfinished jobs reconcile on restart. */
  async close(): Promise<void> {
    clearInterval(this.#watchdog);
    await Promise.all([...this.#runs].map(([id, run]) => this.#retire(id, run)));
  }

  /** Reserve a tool only after every managed process using it has closed. */
  reserveTool(tool: Tool, work: () => Promise<void>): Promise<void> | undefined {
    if (this.#maintenance.has(tool)) return undefined;
    for (const id of [...this.#runs.keys(), ...this.#closing.keys()]) {
      if (this.#toolOf(this.get(id)) === tool) return undefined;
    }
    const reserved = Promise.resolve().then(work).finally(() => this.#maintenance.delete(tool));
    this.#maintenance.set(tool, reserved);
    return reserved;
  }

  requireInput(id: string): void { this.#update(this.get(id).id, { move: "ask" }); }

  acceptAnswer(id: string): void {
    const job = this.get(id);
    if (job.state === "working") return;
    if (job.state !== "input-required") throw closed(job);
    this.#update(job.id, { move: "answer" });
    this.#runs.get(job.id)?.watch.progress();
  }

  async answerInput(id: string, text?: string): Promise<Job> {
    const job = this.get(id);
    this.requireRunFolder(job.id);
    this.acceptAnswer(id);
    if (text !== undefined) await this.#deliver(job.id, text);
    return this.get(id);
  }

  whenIdle(id: string, signal: AbortSignal): Promise<void> {
    const jobId = this.get(id).id;
    return new Promise((resolve) => {
      const check = () => { if (!this.#runs.get(jobId)?.active || signal.aborted) finish(); };
      const finish = () => { this.#changed.off(jobId, check); signal.removeEventListener("abort", finish); resolve(); };
      this.#changed.on(jobId, check);
      signal.addEventListener("abort", finish);
      check();
    });
  }

  /** Registers the workers and fails the jobs a previous daemon left running. Run once, before serving. */
  reconcile(): void {
    const known = new Set<string>(this.#store.listWorkers().map((w) => w.id));
    for (const tool of tools) {
      if (!known.has(tool)) this.#store.upsertWorker({ id: WorkerId.parse(tool), tool, plan: "unknown", login: "ok", limits: [] });
    }
    for (const job of this.#store.listJobs()) {
      if (job.untracked || (job.state !== "submitted" && job.state !== "working")) continue;
      const summary = "The Pitwall daemon stopped while this job ran.";
      this.#update(job.id, { move: "fail", result: { files: [], ...job.result, summary } });
    }
  }

  async run({ task, title, worker, dir, agent, parent }: RequestOf<"run">, connector?: string): Promise<Job> {
    if (parent !== undefined) this.get(parent);
    const allowed = dir === undefined ? undefined : allowedDir(dir, this.#config().roots, this.#dataHome);
    const workerId = worker === "auto" ? pickWorker(this.#store.listWorkers(), this.#now()) : WorkerId.parse(worker);
    const id = JobId.parse(`job-${randomBytes(4).toString("hex")}`);
    const folder = await prepareFolder(this.#jobsDir, id, allowed);
    this.#folders.set(id, folder);
    const job = this.#store.createJob({ id, requestedBy: AgentId.parse(agent), worker: workerId, parent: parent === undefined ? undefined : JobId.parse(parent), ...(title === undefined ? {} : { title: title.replace(/\s+/g, " ").trim() }), task, dir: folder.workdir }, connector);
    this.#launch(job, task, undefined);
    return job;
  }

  async reply({ job: id, text, agent, messageId }: RequestOf<"reply">): Promise<Job> {
    const job = this.get(id);
    this.requireRunFolder(job.id);
    if (messageId !== undefined) {
      const old = this.#store.getMessage(messageId);
      if (old) {
        if (old.job !== job.id || old.body !== text || !("agent" in old.from) || old.from.agent !== agent) throw new PitwallError("message_conflict", "message id was already used");
        return job;
      }
    }
    const plan = job.untracked ? undefined : replyPlans[job.state];
    if (plan === undefined) throw closed(job);
    const note: Message = { id: MessageId.parse(messageId ?? randomUUID()), job: job.id, from: { agent: AgentId.parse(agent) }, kind: plan.kind, body: text, at: this.#now() };
    this.#store.appendMessage(note);
    if (plan.move === "answer") this.acceptAnswer(job.id);
    else if (plan.move) this.#update(job.id, { move: plan.move });
    await this.#deliver(job.id, text);
    return this.get(id);
  }

  /** Dismisses external sessions. For a running Pitwall job, interrupts and cancels the turn. */
  async stop(id: string): Promise<Job> {
    const job = this.get(id);
    if (job.untracked) return job.dismissed ? job : this.#store.updateJob(job.id, { dismissed: true });
    const run = this.#runs.get(job.id);
    if (run) run.stopping = true;
    if (run && !run.instance && job.state === "working") {
      this.#update(job.id, { move: "cancel" });
      void this.#retire(job.id, run);
      return this.get(id);
    }
    const driver = run && runningStates.includes(job.state)
      ? run.instance ?? await Promise.race([run.driver.catch(() => undefined), sleep(STOP_GRACE_MS).then(() => undefined)])
      : undefined;
    if (driver) {
      await Promise.race([driver.interrupt().catch(() => {}), sleep(STOP_GRACE_MS)]);
      await this.settled(job.id, { timeoutMs: STOP_GRACE_MS });
    }
    const move = runningStates.includes(this.get(id).state) ? legal(this.get(id), "cancel") : undefined;
    if (move) this.#update(job.id, { move });
    if (run) this.#retire(job.id, run);
    return this.get(id);
  }

  /** Resolves with the job once it is completed, canceled, failed or input-required, or when the timeout or signal fires. */
  settled(id: string, { timeoutMs, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Job> {
    const jobId = this.get(id).id;
    return new Promise((done) => {
      const finish = () => {
        this.#changed.off(jobId, check);
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        done(this.get(jobId));
      };
      const check = () => {
        if (settledStates.includes(this.get(jobId).state)) finish();
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(finish, timeoutMs);
      this.#changed.on(jobId, check);
      signal?.addEventListener("abort", finish);
      check();
    });
  }

  get(id: string, caller?: ConnectorCaller): Job {
    const job = this.#store.getJob(JobId.parse(id), caller);
    if (!job) throw new PitwallError("job_not_found", `no job ${id}`);
    return job;
  }

  /** Every job, newest first. */
  list(caller?: ConnectorCaller): Job[] {
    return this.#store.listJobs(caller).reverse();
  }

  lastActivity(id: JobId): Event | undefined {
    return this.#store.listEvents(id).at(-1);
  }

  requireRunFolder(id: JobId): void {
    if (this.#pruning.has(id)) throw new PitwallError("folder_pruned", "this job's working folder is being pruned; start a new job");
    if (/^job-[a-f0-9]{8}$/.test(id)) requireRunFolder(join(this.#jobsDir, id));
  }

  async prune(options: RequestOf<"prune">) {
    const targets = options.jobs.length ? [...new Set(options.jobs)] : this.list().map((job) => job.id);
    const removed: { jobId: JobId; branch: string | null; deletedBranch: boolean }[] = [];
    const skipped: { jobId: string; reason: string }[] = [];
    const now = this.#now();
    for (const id of targets) {
      const job = this.#store.getJob(JobId.parse(id));
      if (!job) {
        skipped.push({ jobId: id, reason: "not_found" });
        continue;
      }
      if (runningStates.includes(job.state) || this.#runs.has(job.id) || this.#closing.has(job.id)) {
        skipped.push({ jobId: id, reason: "job has a live run" });
        continue;
      }
      if (job.untracked || !/^job-[a-f0-9]{8}$/.test(job.id)) {
        skipped.push({ jobId: id, reason: "no managed job folder" });
        continue;
      }
      if (this.#pruning.has(job.id)) {
        skipped.push({ jobId: id, reason: "prune already in progress" });
        continue;
      }
      if (options.yes) this.#pruning.add(job.id);
      try {
        const outcome = await pruneFolder({
          id: job.id,
          root: join(this.#jobsDir, job.id),
          folder: () => this.#folder(job.id),
          newestEvent: () => this.#store.newestEventTime(job.id),
          now,
          options,
        });
        if ("reason" in outcome) skipped.push({ jobId: id, reason: outcome.reason });
        else removed.push({ jobId: job.id, ...outcome });
      } finally {
        if (options.yes) this.#pruning.delete(job.id);
      }
    }
    return { dryRun: !options.yes, removed, skipped };
  }

  async branch(id: JobId): Promise<string | undefined> {
    return (await this.#folder(id))?.branch;
  }

  /** The job's folder, or undefined for an untracked job or one whose folder record is gone. */
  folder(id: JobId): Promise<Folder | undefined> {
    return this.#folder(id);
  }

  /** Saves the pull request opened for the job's branch. Saving the same one again writes nothing new. */
  recordPr(id: JobId, pr: JobPr): Job {
    this.#update(id, { pr });
    return this.get(id);
  }

  workers(): Worker[] {
    return this.#store.listWorkers();
  }

  autoPick(): WorkerId | undefined {
    try {
      return pickWorker(this.#store.listWorkers(), this.#now());
    } catch {
      return undefined;
    }
  }

  #checkStalls(): void {
    if (!this.#runs.size) return;
    let seconds = DEFAULT_STALL_SECONDS;
    try { seconds = this.#config().stallTimeoutSeconds ?? seconds; }
    catch (error) { this.#log(`using default stall timeout: ${message(error)}`); }
    for (const [id, run] of [...this.#runs]) {
      if (!run.active || run.stopping || run.waitingForExit) continue;
      const job = this.get(id);
      if (job.state !== "working" || job.untracked) continue;
      const reason = run.watch.reason(seconds * 1000);
      if (!reason) {
        // Update the dashboard only at the edges. Partial output need not enter the transcript.
        const silentSinceMs = run.watch.silentSinceMs;
        if (job.silentSinceMs !== silentSinceMs) this.#store.updateJob(id, { silentSinceMs });
        continue;
      }

      const session = run.instance?.sessionId ?? job.sessionId;
      const failure = !session ? "no session ID to resume"
        : run.recoveries >= MAX_RECOVERIES ? `limit of ${MAX_RECOVERIES} automatic resumes reached` : undefined;
      const action = failure ?? `resuming session (attempt ${run.recoveries + 1} of ${MAX_RECOVERIES})`;
      const body = `Worker stalled: ${reason}. ${action}.`;
      const at = this.#now();
      this.#store.appendEvent({ id: EventId.parse(randomUUID()), job: id, at, kind: "message", line: body });
      if (failure) {
        this.#failRun(id, run, body);
        continue;
      }
      this.#store.appendMessage({ id: MessageId.parse(randomUUID()), job: id, from: { worker: id }, kind: "note", body, at });
      // Replace ownership synchronously. Late output cannot settle the new run, and replies
      // wait on its driver while the old process closes. The job stays working throughout.
      const closing = this.#retire(id, run);
      const task = "Pitwall resumed this session after a stall. Check work already done before continuing the original task.";
      this.#launch(job, withPending(task, run.pending), session, { pending: run.pending, recoveries: run.recoveries + 1, closing });
    }
  }

  async #deliver(id: JobId, text: string): Promise<void> {
    const run = this.#runs.get(id);
    const pending = run?.pending ?? [];
    pending.push(text);
    if (run) {
      try {
        const driver = await run.driver;
        if (this.#runs.get(id) !== run) throw closed(this.get(id));
        this.#runNext(id, run, "busy");
        if (this.get(id).state === "working") run.watch.probe();
        await driver.send(text);
        return;
      } catch (error) {
        const current = this.#runs.get(id);
        // A replacement already took these messages into its prompt. Do not send twice.
        if (current?.pending === pending && current !== run) return;
        if (current !== run) throw error;
        this.#log(`job ${id}: send failed, resuming the session instead: ${message(error)}`);
      }
    }
    const closing = run && this.#retire(id, run);
    const job = this.get(id);
    if (job.sessionId === undefined || !runningStates.includes(job.state)) throw closed(job);
    const task = pending.length === 1 ? text : withPending("Pitwall resumed this session after a send failed.", pending);
    this.#launch(job, task, job.sessionId, { pending, recoveries: run?.recoveries ?? 0, closing });
  }

  #launch(job: Job, task: string, sessionId: string | undefined, continuation?: {
    pending: string[]; recoveries: number; closing?: Promise<boolean>;
  }): void {
    if (job.silentSinceMs !== undefined) this.#store.updateJob(job.id, { silentSinceMs: undefined });
    const closing = continuation?.closing;
    const run = new Run(async (self) => {
      // Both drivers escalate to SIGKILL after ten seconds. Fail safely if exit still isn't confirmed.
      if (closing) {
        self.waitingForExit = true;
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 15_000).unref();
        });
        const exited = await Promise.race([closing, timeout]).finally(() => clearTimeout(timer));
        if (!exited) throw new Error("could not confirm stalled worker exit");
        self.waitingForExit = false;
        self.watch.progress();
      }
      if (self.stopping) throw new Error("job stopped during recovery");
      return this.#start(self, job, task, sessionId);
    });
    run.recoveries = continuation?.recoveries ?? 0;
    run.pending = continuation?.pending ?? [];
    this.#runs.set(job.id, run);
    run.driver.catch((error) => this.#failRun(job.id, run, `could not start the worker: ${message(error)}`));
  }

  #failRun(id: JobId, run: Run, reason: string): void {
    try {
      this.#input(id, run, run.instance, { type: "start-failed", reason });
    } catch (failure) {
      this.#log(`job ${id}: ${failure instanceof Error ? failure.stack : String(failure)}`);
    }
  }

  async #start(run: Run, job: Job, task: string, sessionId: string | undefined): Promise<Driver> {
    this.requireRunFolder(job.id);
    const tool = this.#toolOf(job);
    await this.#maintenance.get(tool)?.catch(() => {});
    const folder = await this.#folder(job.id);
    const jobDir = join(this.#jobsDir, job.id);
    const setup = await runSetup(jobDir, await this.#setup(job, tool, jobDir), folder);
    const driver = this.#drivers(tool, { writableRoots: folder ? await gitWritableRoots(folder) : [] });
    if (this.#runs.get(job.id) !== run) throw new Error("job retired before driver start");
    run.instance = driver;
    void this.#consume(job.id, run, driver);
    await driver.start({ task, progress: run.watch.progress, dir: job.dir, sessionId, mcpServers: [...this.#mcpServers(job), ...setup.mcpServers], setup });
    this.#input(job.id, run, driver, { type: "started" });
    return driver;
  }

  async #consume(id: JobId, run: Run, driver: Driver): Promise<void> {
    try {
      for await (const event of driver.events) {
        if (this.#runs.get(id) !== run) continue;
        if (event.type === "turn-end") {
          run.pending = [];
          run.watch.endTurn();
        } else if (event.type === "activity" && event.child === undefined && event.kind !== "usage") run.watch.progress();
        this.#input(id, run, driver, event.type === "turn-end" ? { ...event, changes: await this.#changes(id) } : event);
      }
      if (this.#runs.get(id) === run) this.#input(id, run, driver, { type: "exited", changes: await this.#changes(id) });
    } catch (error) {
      this.#log(`job ${id}: ${error instanceof Error ? error.stack : String(error)}`);
      this.#failRun(id, run, "The worker event stream failed.");
    } finally {
      clearTimeout(run.idle);
      if (this.#runs.get(id) === run) this.#runs.delete(id);
      this.#changed.emit(id);
    }
  }

  #input(id: JobId, run: Run, driver: Driver | undefined, input: JobInput): void {
    // Drop late output from a retired run. Either stop already settled the job, or a newer run owns it.
    if (this.#runs.get(id) !== run) return;
    const job = this.#store.getJob(id);
    if (!job) return;
    if (input.type === "started") run.watch.progress();
    const tool = this.#toolOf(job);
    this.#apply(id, run, tool, reduce(job, input, { now: this.#now(), newId: randomUUID, sessionId: driver?.sessionId, tool }));
  }

  #apply(id: JobId, run: Run, tool: Tool, effects: readonly Effect[]): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case "login":
          this.#onLogin(tool, effect.reading);
          break;
        case "event":
          this.#store.appendEvent(effect.event);
          break;
        case "limits":
          this.#mergeLimits(effect.worker, effect.limits);
          break;
        case "job":
          this.#update(id, effect.change);
          break;
        case "run":
          this.#runNext(id, run, effect.next);
          break;
      }
    }
  }

  #runNext(id: JobId, run: Run, next: RunNext): void {
    clearTimeout(run.idle);
    if (next === "idle") run.recoveries = 0;
    if (!run.active && next === "busy") run.watch.progress();
    run.active = next === "busy";
    this.#changed.emit(id);
    run.idle = undefined;
    if (next === "idle") run.idle = setTimeout(() => this.#retire(id, run), this.#idleCloseMs).unref();
    if (next === "done") this.#retire(id, run);
  }

  #retire(id: JobId, run: Run): Promise<boolean> {
    clearTimeout(run.idle);
    if (this.#runs.get(id) === run) this.#runs.delete(id);
    this.#closing.set(id, (this.#closing.get(id) ?? 0) + 1);
    this.#changed.emit(id);
    const closing = run.instance ? run.instance.close() : run.driver.then((driver) => driver.close(), () => undefined);
    return closing.then(() => true, (error) => {
      this.#log(`job ${id}: close failed: ${message(error)}`);
      return false;
    }).finally(() => {
      const count = this.#closing.get(id) ?? 1;
      if (count === 1) this.#closing.delete(id);
      else this.#closing.set(id, count - 1);
    });
  }

  #update(id: JobId, change: JobChange): void {
    this.#store.transaction(() => {
      const previous = this.get(id);
      const job = this.#store.updateJob(id, change);
      if (job.state === previous.state || !(job.state === "completed" || job.state === "failed" || job.state === "canceled")) return;
      const summary = change.result?.summary;
      this.#store.appendMessage({
        id: MessageId.parse(randomUUID()), job: id, from: { worker: id }, kind: "result",
        body: summary?.trim() ? summary : `Job ${job.state}.`, at: this.#now(),
      });
    });
    this.#changed.emit(id);
  }

  #mergeLimits(id: WorkerId, limits: readonly WorkerLimit[]): void {
    const worker = this.#store.listWorkers().find((w) => w.id === id);
    if (!worker) return;
    const windows = new Set(limits.map((l) => l.window));
    this.#store.upsertWorker({ ...worker, limits: [...worker.limits.filter((l) => !windows.has(l.window)), ...limits] });
  }

  async #changes(id: JobId): Promise<Changes> {
    const folder = await this.#folder(id);
    if (!folder) return { files: [] };
    try {
      return await collectChanges(folder);
    } catch (error) {
      this.#log(`job ${id}: could not read changes: ${message(error)}`);
      return { files: [], branch: folder.branch };
    }
  }

  async #folder(id: JobId): Promise<Folder | undefined> {
    if (!this.#folders.has(id)) this.#folders.set(id, await readFolder(join(this.#jobsDir, id, "folder.json")));
    return this.#folders.get(id);
  }

  #toolOf(job: Job): Tool {
    const worker = this.#store.listWorkers().find((w) => w.id === job.worker);
    if (!worker) throw new Error(`unknown worker ${job.worker}`);
    return worker.tool;
  }
}

function withPending(task: string, pending: string[]): string {
  if (!pending.length) return task;
  return `${task}\n\nMessages from this turn you may not have seen, in order. Respect the latest instructions and avoid repeating completed actions.\n${pending.join("\n\n")}`;
}

function closed(job: Job): PitwallError {
  const why = job.untracked ? "was not started by Pitwall" : `is ${job.state}`;
  return new PitwallError("job_closed", `job ${job.id} ${why} and cannot take this command. Start a new job instead.`);
}
