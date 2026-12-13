import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { JobId, TITLE_CHARS, deriveTitle, type Job, type Worker } from "@pitwall/protocol";
import { workerEnv } from "./drivers/env.ts";
import type { Store } from "./store/store.ts";

/**
 * Generated job titles, like chat session titles.
 *
 * The tools' own session logs carry no title for non-interactive runs, so the daemon asks the job's own
 * tool for one: one short, tool-free call that saves no session, run in a scratch folder outside every
 * job. It runs in the background after the job exists, so a job never waits for its title. Each job gets
 * at most one attempt, kept in `job_titles`. Until a title arrives, or when generation fails, readers
 * show the title derived from the task (`jobTitle` in the protocol).
 */

type Tool = Worker["tool"];

export type Generate = (tool: Tool, task: string, signal: AbortSignal) => Promise<string>;

type Options = {
  store: Store;
  generate: Generate;
  /** Read before each pass, so turning titles off in config.json needs no restart. */
  enabled: () => boolean;
  log?: (line: string) => void;
  concurrency?: number;
  timeoutMs?: number;
  pollMs?: number;
  /** Consecutive failures for one tool before that tool rests. */
  maxFailures?: number;
  restMs?: number;
  now?: () => number;
};

const tables = `
  CREATE TABLE IF NOT EXISTS job_titles (
    job TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed', 'skipped'))
  ) STRICT;
`;

/** Tasks this short already make a good title, so generating one would only spend the plan. */
export function needsGeneration(task: string): boolean {
  const flat = task.replace(/\s+/g, " ").trim();
  return flat.split(" ").length > 8 || flat.length > 60 || /\n/.test(task.trim());
}

/** Keeps only a single plain line from a model's answer, or nothing when the answer is not a title. */
export function cleanTitle(raw: string): string | undefined {
  const line = raw.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (!line) return undefined;
  const title = line
    .replace(/^(?:#+\s*|title\s*:\s*)/i, "")
    .replace(/[*_]{1,2}/g, "")
    .replace(/^["'“‘`]+|["'”’`]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.:;,]+$/, "")
    .trim();
  if (!title || /[<>]/.test(title)) return undefined;
  return deriveTitle(title, TITLE_CHARS);
}

export class Titles {
  readonly #store: Store;
  readonly #generate: Generate;
  readonly #enabled: () => boolean;
  readonly #log: (line: string) => void;
  readonly #concurrency: number;
  readonly #timeoutMs: number;
  readonly #pollMs: number;
  readonly #maxFailures: number;
  readonly #restMs: number;
  readonly #now: () => number;
  readonly #running = new Map<string, Promise<void>>();
  readonly #failures = new Map<Tool, { count: number; until: number }>();
  readonly #stop = new AbortController();
  #timer: NodeJS.Timeout | undefined;

  constructor({ store, generate, enabled, log = () => {}, concurrency = 1, timeoutMs = 45_000, pollMs = 3000, maxFailures = 3, restMs = 30 * 60_000, now = Date.now }: Options) {
    this.#store = store; this.#generate = generate; this.#enabled = enabled; this.#log = log;
    this.#concurrency = concurrency; this.#timeoutMs = timeoutMs; this.#pollMs = pollMs;
    this.#maxFailures = maxFailures; this.#restMs = restMs; this.#now = now;
    store.database.exec(tables);
    // An attempt a previous daemon left unfinished is not repeated: the job keeps its derived title.
    store.database.prepare("UPDATE job_titles SET state = 'failed' WHERE state = 'pending'").run();
  }

  start(): void {
    const loop = () => { this.tick(); this.#timer = setTimeout(loop, this.#pollMs); this.#timer.unref?.(); };
    loop();
  }

  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#stop.abort();
    await Promise.allSettled(this.#running.values());
  }

  /** Waits for the attempts in flight. For tests. */
  async idle(): Promise<void> {
    await Promise.allSettled(this.#running.values());
  }

  /** Starts attempts for jobs without a title, up to the concurrency cap. Never waits for them. */
  tick(): void {
    if (this.#stop.signal.aborted || !this.#enabled()) return;
    const attempted = new Set((this.#store.database.prepare("SELECT job FROM job_titles").all() as { job: string }[]).map((r) => r.job));
    const workers = new Map(this.#store.listWorkers().map((w) => [w.id as string, w]));
    for (const job of this.#store.listJobs()) {
      if (this.#running.size >= this.#concurrency) return;
      if (attempted.has(job.id) || this.#running.has(job.id) || job.dismissed) continue;
      if (job.title?.trim() || job.generatedTitle || !needsGeneration(job.task)) { this.#mark(job.id, "skipped"); continue; }
      const worker = workers.get(job.worker);
      // A tool without a working login is tried again once it has one.
      if (!worker || worker.login !== "ok" || this.#resting(worker.tool)) continue;
      this.#attempt(job, worker.tool);
    }
  }

  #resting(tool: Tool): boolean {
    const failures = this.#failures.get(tool);
    return failures !== undefined && failures.count >= this.#maxFailures && this.#now() < failures.until;
  }

  #mark(job: string, state: "pending" | "done" | "failed" | "skipped"): void {
    this.#store.database.prepare("INSERT INTO job_titles (job, state) VALUES (?, ?) ON CONFLICT (job) DO UPDATE SET state = excluded.state").run(job, state);
  }

  #attempt(job: Job, tool: Tool): void {
    this.#mark(job.id, "pending");
    const work = (async () => {
      const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.#timeoutMs)]);
      let title: string | undefined;
      try {
        title = cleanTitle(await this.#generate(tool, job.task, signal));
      } catch {
        title = undefined;
      }
      if (title === undefined) {
        const previous = this.#failures.get(tool)?.count ?? 0;
        this.#failures.set(tool, { count: previous + 1, until: this.#now() + this.#restMs });
        if (previous + 1 === this.#maxFailures) this.#log(`title generation with ${tool} failed ${previous + 1} times; resting`);
        this.#mark(job.id, "failed");
        return;
      }
      this.#failures.delete(tool);
      try {
        this.#store.transaction(() => {
          this.#store.updateJob(JobId.parse(job.id), { generatedTitle: title });
          this.#mark(job.id, "done");
        });
      } catch {
        this.#mark(job.id, "failed");
      }
    })().finally(() => this.#running.delete(job.id));
    this.#running.set(job.id, work);
  }
}

const TASK_CHARS = 2000;
const OUTPUT_BYTES = 4096;

export const titlePrompt = (task: string) =>
  `Write a title of 3 to 8 words for the coding task between the markers, like a chat session title. Reply with the title only. No quotes, no markdown, no final period.\n<task>\n${task.slice(0, TASK_CHARS)}\n</task>\n`;

/** The tool-free, session-free one-shot command for each tool. The prompt goes on stdin. */
export function titleCommand(tool: Tool): string[] {
  return tool === "claude"
    ? ["claude", "-p", "--model", "haiku", "--tools", "", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "", "--output-format", "text"]
    : ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "read-only", "-c", "model_reasoning_effort=low", "-"];
}

/**
 * Generates a title with the installed, unmodified CLI. It uses the CLI's own saved login and the same
 * scrubbed environment as workers, so it reads no login file and never passes CLAUDE_CODE_OAUTH_TOKEN.
 */
export function cliGenerate({ dir, commands = titleCommand }: { dir: string; commands?: (tool: Tool) => string[] }): Generate {
  return (tool, task, signal) => new Promise((resolve, reject) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const [bin, ...args] = commands(tool);
    const proc = spawn(bin!, args, { cwd: dir, env: workerEnv(process.env, []), stdio: ["pipe", "pipe", "ignore"], signal, killSignal: "SIGKILL" });
    let out = "";
    proc.stdout.on("data", (chunk: Buffer) => { if (out.length < OUTPUT_BYTES) out += chunk.toString("utf8"); });
    proc.stdin.on("error", () => {});
    proc.once("error", reject);
    proc.once("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${tool} exited ${code}`))));
    proc.stdin.end(titlePrompt(task));
  });
}
