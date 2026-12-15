import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentId, EventId, JobId, WebhookNotice, WorkerId, type Job, type Worker } from "@pitwall/protocol";
import type { Driver, DriverEvent, DriverStart } from "./drivers/driver.ts";
import { publishGuidance } from "./guidance.ts";
import { Jobs, pickWorker, type Tool, type TurnLogin } from "./jobs.ts";
import { pitwallPaths } from "./config.ts";
import { Roots } from "./roots.ts";
import { Bridge } from "./bridge/bridge.ts";
import { answer } from "./daemon.ts";
import { PitwallError, type RequestOf } from "./cli/wire.ts";
import { Store } from "./store/store.ts";
import { StallWatch } from "./stall.ts";

const now = new Date("2026-12-01T12:00:00.000Z");
const later = new Date("2026-12-01T14:00:00.000Z");
const earlier = new Date("2026-12-01T10:00:00.000Z");

const worker = (tool: Tool, limits: Worker["limits"] = [], login: Worker["login"] = "ok"): Worker => ({
  id: WorkerId.parse(tool),
  tool,
  plan: "unknown",
  login,
  limits,
});

describe("pickWorker", () => {
  const cases: [name: string, workers: Worker[], expected: string][] = [
    ["known room beats no reading", [worker("claude", [{ window: "5h", resetsAt: later }]), worker("codex", [{ window: "5h", usedPercent: 30, resetsAt: later }])], "codex"],
    ["no reading beats a full window", [worker("claude", [{ window: "5h", resetsAt: later }]), worker("codex", [{ window: "5h", usedPercent: 85, resetsAt: later }])], "claude"],
    ["ties go to codex when nothing has run", [worker("claude"), worker("codex")], "codex"],
    ["a passed reset counts as 0% used", [worker("claude"), worker("codex", [{ window: "5h", usedPercent: 95, resetsAt: earlier }])], "codex"],
    ["a passed reset without a percent stays unknown", [worker("claude", [{ window: "5h", resetsAt: earlier }]), worker("codex", [{ window: "5h", usedPercent: 50, resetsAt: later }])], "codex"],
    ["a full weekly window counts as full", [worker("claude"), worker("codex", [{ window: "5h", usedPercent: 10, resetsAt: later }, { window: "week", usedPercent: 100, resetsAt: later }])], "claude"],
    ["a worker without a working login is skipped", [worker("claude"), worker("codex", [{ window: "5h", usedPercent: 5, resetsAt: later }], "expired")], "claude"],
    ["the least full wins when all are full", [worker("claude", [], "missing"), worker("codex", [{ window: "5h", usedPercent: 95, resetsAt: later }])], "codex"],
  ];
  it.each(cases)("%s", (_, workers, expected) => {
    expect(pickWorker(workers, now)).toBe(expected);
  });

  it("throws no_worker when no login works", () => {
    expect(() => pickWorker([worker("claude", [], "expired"), worker("codex", [], "missing")], now)).toThrow(
      expect.objectContaining({ code: "no_worker" }),
    );
  });
});

// ---- The job lifecycle, against a fake driver and a real store and git

class FakeDriver implements Driver {
  readonly #out = new Readable({ objectMode: true, read() {} });
  readonly events: AsyncIterable<DriverEvent> = this.#out;
  readonly tool: Tool;
  readonly writableRoots: readonly string[];
  started: DriverStart | undefined;
  sent: string[] = [];
  interrupts = 0;
  closed = false;
  sessionId: string | undefined;

  constructor(tool: Tool, writableRoots: readonly string[]) {
    this.tool = tool;
    this.writableRoots = writableRoots;
  }

  async start(input: DriverStart) {
    this.started = input;
    this.sessionId = input.sessionId ?? `session-${Math.random().toString(16).slice(2)}`;
  }
  async send(text: string) {
    this.sent.push(text);
  }
  async interrupt() {
    this.interrupts++;
    this.emit({ type: "turn-end", outcome: "canceled", text: "" });
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.#out.push(null);
  }
  emit(event: DriverEvent) {
    if (!this.closed) this.#out.push(event);
  }
}

let root: string;
let repo: string;
let store: Store;
let drivers: FakeDriver[];
let logins: [Tool, TurnLogin][];
let jobs: Jobs;
let stallTimeoutSeconds: number | undefined;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    stdio: "pipe",
    encoding: "utf8",
  });

async function setup() {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pitwall-jobs-")));
  repo = join(root, "repos", "app");
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "# app\n");
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  store = Store.open(join(root, "store.db"));
  drivers = [];
  logins = [];
  stallTimeoutSeconds = undefined;
  jobs = new Jobs({
    store,
    jobsDir: join(root, "jobs"),
    config: () => ({ roots: [join(root, "repos")], stallTimeoutSeconds }),
    drivers: (tool, { writableRoots }) => {
      const driver = new FakeDriver(tool, writableRoots);
      drivers.push(driver);
      return driver;
    },
    now: () => now,
    onLogin: (tool, reading) => logins.push([tool, reading]),
    idleCloseMs: 50,
  });
  jobs.reconcile();
}

async function teardown() {
  await jobs.close();
  for (const driver of drivers) await driver.close();
  await sleep(20);
  store.close();
  rmSync(root, { recursive: true, force: true });
}

// Only the lifecycle tests need a repo, a store and git, so only they pay for them.
function withJobs() {
  beforeEach(setup);
  afterEach(teardown);
}

const runRequest = (over: Partial<RequestOf<"run">> = {}): RequestOf<"run"> => ({
  op: "run",
  task: "add a test",
  worker: "codex",
  dir: repo,
  agent: "grok",
  wait: false,
  ...over,
});

async function until<T>(read: () => T, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = read();
    if (ok(value)) return value;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}; last ${JSON.stringify(read())}`);
}

const working = (id: string) => until(() => jobs.get(id), (job) => job.state === "working", "working");
const lastDriver = () => drivers.at(-1)!;

async function started(over: Partial<RequestOf<"run">> = {}): Promise<{ job: Job; driver: FakeDriver }> {
  const job = await jobs.run(runRequest(over));
  await working(job.id);
  return { job: jobs.get(job.id), driver: lastDriver() };
}

describe("stall recovery", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "performance", "setInterval", "clearInterval"] }); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  withJobs();

  const resume = async (attempt: number) => {
    vi.advanceTimersByTime(600_000);
    await until(() => drivers.length, (n) => n === attempt + 1, "replacement driver");
    return lastDriver();
  };

  it.each(["claude", "codex"] as const)("resumes a silent %s session without closing the job", async (worker) => {
    const { job, driver } = await started({ worker });
    vi.advanceTimersByTime(585_000);
    expect(driver.closed).toBe(false);
    vi.advanceTimersByTime(15_000);
    expect(driver.closed).toBe(true);
    expect(jobs.get(job.id).state).toBe("working");
    await until(() => drivers.length, (n) => n === 2, "resume");
    expect(lastDriver().started).toMatchObject({ dir: job.dir, sessionId: job.sessionId, task: expect.stringContaining("stall") });
    expect(store.listEvents(job.id)).toMatchObject([{ line: expect.stringContaining("no activity for 600s") }]);
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "note", body: expect.stringContaining("attempt 1") }]);
    lastDriver().emit({ type: "turn-end", outcome: "completed", text: "finished" });
    expect((await jobs.settled(job.id)).state).toBe("completed");
  });

  const steer = (job: Job, text: string) => jobs.reply({ op: "reply", job: job.id, text, messageId: text, agent: "owner", wait: false });

  it("does not probe a recently active worker and cancels a probe on partial output during send", async () => {
    const { job, driver } = await started();
    vi.advanceTimersByTime(119_000);
    await steer(job, "early");
    vi.advanceTimersByTime(106_000);
    expect(driver.closed).toBe(false);
    vi.spyOn(driver, "send").mockImplementationOnce(async () => driver.started!.progress!());
    await steer(job, "later");
    vi.advanceTimersByTime(105_000);
    expect(driver.closed).toBe(false);
    expect(jobs.get(job.id).silentSinceMs).toBeUndefined();
  });

  it("resumes after 90 seconds without progress and carries each steer once without extending the probe", async () => {
    const { job, driver } = await started();
    vi.advanceTimersByTime(120_000);
    await steer(job, "STEER-A");
    vi.advanceTimersByTime(75_000);
    driver.emit({ type: "activity", kind: "usage", at: now, line: "tokens" });
    await until(() => jobs.lastActivity(job.id)?.line, (line) => line === "tokens", "usage");
    await steer(job, "STEER-B");
    expect(driver.closed).toBe(false);
    vi.advanceTimersByTime(15_000);
    await until(() => drivers.length, (n) => n === 2, "probe recovery");
    await steer(job, "STEER-A");
    expect(driver.sent).toEqual(["STEER-A", "STEER-B"]);
    expect(lastDriver().started?.sessionId).toBe(job.sessionId);
    expect(lastDriver().started?.task.match(/STEER-./g)).toEqual(["STEER-A", "STEER-B"]);
    expect(lastDriver().sent).toEqual([]);
    expect(jobs.lastActivity(job.id)?.line).toContain("90s after a steer");
    expect(jobs.get(job.id).silentSinceMs).toBeUndefined();
  });

  it("starts a fresh window when answering an input wait, then probes a silent working session", async () => {
    const { job, driver } = await started({ worker: "claude" });
    jobs.requireInput(job.id);
    vi.advanceTimersByTime(900_000);
    await steer(job, "answer");
    vi.advanceTimersByTime(120_000);
    expect(driver.closed).toBe(false);
    await jobs.answerInput(job.id, "follow-up");
    vi.advanceTimersByTime(90_000);
    await until(() => drivers.length, (n) => n === 2, "reply recovery");
    expect(lastDriver().started?.task).toContain("answer\n\nfollow-up");
    expect(lastDriver().sent).toEqual([]);
  });

  const status = (job?: string) => answer(jobs, JSON.stringify({ op: "status", job }), new AbortController().signal,
    () => {}, new Roots(pitwallPaths({ PITWALL_HOME: root }), store));

  it.each(["claude", "codex"] as const)("keeps a quiet %s tool running through a steer without reporting silence", async (worker) => {
    const { job, driver } = await started({ worker });
    const progress = driver.started!.progress!;
    vi.advanceTimersByTime(120_000);
    await steer(job, "before build");
    progress({ id: "build", running: true });
    vi.advanceTimersByTime(150_000);
    expect(jobs.get(job.id).silentSinceMs).toBeUndefined();
    expect(JSON.stringify(await status(job.id))).not.toContain("silent_seconds");
    await steer(job, "during build");
    vi.advanceTimersByTime(600_000);
    expect(driver.closed).toBe(false);
    expect(driver.sent).toEqual(["before build", "during build"]);
    expect(JSON.stringify(await status())).not.toContain("silent_seconds");
    progress({ id: "build", running: false });
    vi.advanceTimersByTime(120_000);
    expect(await status(job.id)).toMatchObject({ result: { silent_seconds: 120 } });
    expect(drivers).toHaveLength(1);
  });

  it.each([180, 1200])("honors a configured %is timeout after a steer", async (seconds) => {
    stallTimeoutSeconds = seconds;
    const { job, driver } = await started();
    vi.advanceTimersByTime(120_000);
    await steer(job, "check");
    vi.advanceTimersByTime(seconds * 1000 - 120_000 - 15_000);
    expect(driver.closed).toBe(false);
    vi.advanceTimersByTime(15_000);
    await until(() => drivers.length, (n) => n === 2, "configured timeout");
    expect(jobs.lastActivity(job.id)?.line).toContain(`no activity for ${seconds}s`);
  });

  it("shows silence in both status views until the worker makes progress", async () => {
    const { job, driver } = await started();
    vi.advanceTimersByTime(119_000);
    expect(JSON.stringify(await status())).not.toContain("silent_seconds");
    vi.advanceTimersByTime(1_000);
    await steer(job, "check");
    expect(await status(job.id)).toMatchObject({ result: { silent_seconds: 120 } });
    vi.advanceTimersByTime(15_000);
    expect(await status()).toMatchObject({ result: { jobs: [{ silent_seconds: 135 }] } });
    driver.started!.progress!();
    vi.advanceTimersByTime(15_000);
    expect(JSON.stringify(await status(job.id))).not.toContain("silent_seconds");
  });

  it("carries steers across both retries once per message ID and clears them on completion", async () => {
    const { job } = await started();
    const steer = (text: string) => jobs.reply({ op: "reply", job: job.id, text, messageId: text, agent: "owner", wait: false });
    vi.advanceTimersByTime(300_000);
    await steer("STEER-XYZ");
    await steer("STEER-XYZ");
    vi.advanceTimersByTime(300_000);
    await until(() => drivers.length, (n) => n === 2, "first resume");
    await steer("STEER-XYZ");
    expect(lastDriver().started?.task?.match(/STEER-XYZ/g)).toHaveLength(1);
    expect(lastDriver().sent).toEqual([]);
    await steer("SECOND");
    const second = await resume(2);
    expect(second.started?.task).toMatch(/STEER-XYZ\s+SECOND/);
    expect(store.listMessages(job.id).filter((m) => m.kind === "steer")).toHaveLength(2);
    second.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(job.id);
    await steer("NEXT");
    const next = await resume(3);
    expect(next.started?.task).toContain("NEXT");
    expect(next.started?.task).not.toMatch(/STEER-XYZ|SECOND/);
    expect(jobs.lastActivity(job.id)?.line).toContain("attempt 1");
  });

  it("keeps an in-flight steer when close rejects the send and queues a reply during recovery", async () => {
    const { job, driver } = await started();
    let rejectSend = () => {};
    let finishClose = () => {};
    const sending = new Promise<void>((_, reject) => { rejectSend = () => reject(new Error("worker exited")); });
    const closing = new Promise<void>((resolve) => { finishClose = resolve; });
    const send = vi.spyOn(driver, "send").mockReturnValueOnce(sending);
    vi.spyOn(driver, "close").mockReturnValueOnce(closing);
    const steer = (text: string) => jobs.reply({ op: "reply", job: job.id, text, messageId: text, agent: "owner", wait: false });
    const before = steer("pending");
    await until(() => send.mock.calls.length, Boolean, "pending send");
    vi.advanceTimersByTime(600_000);
    const during = steer("during");
    rejectSend();
    finishClose();
    await Promise.all([before, during]);
    await steer("pending");
    await steer("during");
    expect(lastDriver().started?.task).toContain("pending");
    expect(lastDriver().started?.task).not.toContain("during");
    expect(lastDriver().sent).toEqual(["during"]);
    expect(drivers).toHaveLength(2);
  });

  it("requires the configured wall-time silence and wake grace even when a tool was open", () => {
    const watch = new StallWatch();
    watch.progress({ id: "tool", running: true });
    const timeout = 45 * 60_000;
    vi.setSystemTime(Date.now() + 38 * 60_000);
    expect(watch.reason(timeout)).toBeUndefined();
    vi.advanceTimersByTime(7 * 60_000);
    expect(watch.reason(timeout)).toBeUndefined();
    vi.advanceTimersByTime(30_000);
    expect(watch.reason(timeout)).toContain("clock jump");
  });

  it("checks every working job after suspend and spares workers that make progress on wake", async () => {
    const silent = await started();
    const active = await started({ worker: "claude" });
    vi.setSystemTime(Date.now() + 38 * 60_000);
    vi.advanceTimersByTime(15_000);
    expect(silent.driver.closed).toBe(false);
    active.driver.emit({ type: "activity", kind: "message", at: now, line: "back" });
    await until(() => jobs.lastActivity(active.job.id), Boolean, "activity");
    vi.advanceTimersByTime(30_000);
    expect(silent.driver.closed).toBe(true);
    expect(jobs.lastActivity(silent.job.id)?.line).toContain("clock jump");
    expect(active.driver.closed).toBe(false);
    await until(() => drivers.length, (n) => n === 3, "resume");
  });

  it("recovers a stalled parent despite continuous background child messages and tool activity", async () => {
    const { job, driver } = await started({ worker: "claude" });
    const progress = driver.started!.progress!;
    progress({ id: "wait", running: true, waitFor: ["foreground"] });
    for (let i = 0; i < 10; i++) {
      if (i === 2) {
        expect(jobs.get(job.id).silentSinceMs).toBeUndefined();
        await steer(job, "while waiting");
      }
      progress({ child: "background" });
      driver.emit({ type: "activity", child: "background", kind: "tool", line: `step ${i}`, at: now });
      await until(() => jobs.lastActivity(job.id)?.line, (line) => line === `step ${i}`, "child transcript");
      vi.advanceTimersByTime(60_000);
    }
    expect(driver.closed).toBe(true);
    await until(() => drivers.length, (n) => n === 2, "parent recovery");
    expect(lastDriver().started?.sessionId).toBe(job.sessionId);
  });

  it("credits only the child being awaited and stops credit when the wait ends", async () => {
    const { driver } = await started();
    const progress = driver.started!.progress!;
    progress({ id: "wait", running: true, waitFor: ["child"] });
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(540_000);
      progress({ child: "child" });
    }
    expect(driver.closed).toBe(false);
    progress({ id: "wait", running: false });
    vi.advanceTimersByTime(540_000);
    progress({ child: "child" });
    vi.advanceTimersByTime(60_000);
    expect(driver.closed).toBe(true);
    await until(() => drivers.length, (n) => n === 2, "parent recovery");
  });

  it("protects parallel tools and input waits and restarts the idle window on progress", async () => {
    const { driver, job } = await started();
    const progress = driver.started!.progress!;
    for (const id of ["a", "b"]) progress({ id, running: true });
    progress({ id: "a", running: false });
    vi.advanceTimersByTime(1_200_000);
    progress({ id: "b", running: false });
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(585_000);
      progress();
    }
    jobs.requireInput(job.id);
    vi.advanceTimersByTime(3_600_000);
    jobs.acceptAnswer(job.id);
    vi.advanceTimersByTime(585_000);
    expect(driver.closed).toBe(false);
    expect(drivers).toHaveLength(1);
  });

  it("limits the silence allowed for a tool that never reports completion", async () => {
    const { job, driver } = await started();
    driver.started!.progress!({ id: "long-command", running: true });
    vi.advanceTimersByTime(3_585_000);
    expect(driver.closed).toBe(false);
    vi.advanceTimersByTime(15_000);
    expect(driver.closed).toBe(true);
    expect(jobs.lastActivity(job.id)?.line).toContain("no tool activity");
    await until(() => drivers.length, (n) => n === 2, "resume");
  });

  it("fails without starting a fresh session if the worker never reported an ID", async () => {
    vi.spyOn(FakeDriver.prototype, "start").mockImplementationOnce(async () => {});
    const { job, driver } = await started();
    vi.advanceTimersByTime(600_000);
    expect(driver.closed).toBe(true);
    expect(jobs.get(job.id)).toMatchObject({ state: "failed", result: { summary: expect.stringContaining("no session ID") } });
    expect(drivers).toHaveLength(1);
  });

  it("honors a stop while the stalled worker is closing", async () => {
    const { job, driver } = await started();
    let finish = () => {};
    const closing = new Promise<void>((resolve) => { finish = resolve; });
    vi.spyOn(driver, "close").mockImplementationOnce(() => closing);
    vi.advanceTimersByTime(600_000);
    const stopped = jobs.stop(job.id);
    finish();
    expect((await stopped).state).toBe("canceled");
    await sleep(20);
    expect(drivers).toHaveLength(1);
  });

  it("fails safely if the old process never confirms exit", async () => {
    const { job, driver } = await started();
    vi.spyOn(driver, "close").mockImplementationOnce(async () => { throw new Error("close failed"); });
    vi.advanceTimersByTime(600_000);
    expect((await jobs.settled(job.id)).result?.summary).toContain("could not confirm stalled worker exit");
    expect(drivers).toHaveLength(1);
  });

  it.each(["timeout", "probe"])("fails on a third stall by %s and sends the normal result webhook", async (cause) => {
    const paths = pitwallPaths({ PITWALL_HOME: root });
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
    const bridge = new Bridge(store, paths, jobs, () => {});
    try {
      const { job } = await started();
      await resume(1);
      const last = await resume(2);
      if (cause === "probe") {
        vi.advanceTimersByTime(120_000);
        await steer(job, "last try");
        vi.advanceTimersByTime(90_000);
      } else {
        vi.advanceTimersByTime(600_000);
      }
      expect(last.closed).toBe(true);
      expect(drivers).toHaveLength(3);
      expect(jobs.get(job.id)).toMatchObject({ state: "failed", result: { summary: expect.stringContaining("limit of 2") } });
      const result = store.listMessages(job.id).at(-1)!;
      expect(result.kind).toBe("result");
      writeFileSync(join(root, "agents.json"), JSON.stringify({ grok: { url: "http://127.0.0.1:9999/wake", secret: crypto.randomUUID() } }));
      await vi.advanceTimersByTimeAsync(500);
      const [url, request] = send.mock.calls.at(-1)!;
      expect(url).toBe("http://127.0.0.1:9999/wake");
      expect(WebhookNotice.parse(JSON.parse(String(request?.body)))).toMatchObject({
        id: result.id, kind: "result", job: job.id, agent: "grok",
      });
    } finally { await bridge.close(); }
  });
});

describe("run", () => {
  withJobs();

  it("gives a job in a repo its own worktree on pitwall/<job> and starts the worker there", async () => {
    const { job, driver } = await started({ dir: join(repo, "src") });
    expect(job.dir).toBe(join(root, "jobs", job.id, "work", "src"));
    expect(git(repo, "rev-parse", "--abbrev-ref", `pitwall/${job.id}`).trim()).toBe(`pitwall/${job.id}`);
    expect(git(job.dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(`pitwall/${job.id}`);
    expect(driver.tool).toBe("codex");
    expect(driver.started).toMatchObject({ task: "add a test", dir: job.dir, sessionId: undefined });
    expect(job.sessionId).toBe(driver.sessionId);
    expect(job.requestedBy).toBe("grok");
  });

  it("opens the main repo's git paths for the job's branch to the worker's sandbox", async () => {
    const { driver } = await started();
    const gitDir = realpathSync(join(repo, ".git"));
    expect(driver.writableRoots).toEqual([
      expect.stringMatching(new RegExp(`^${gitDir}/worktrees/`)),
      join(gitDir, "objects"),
      join(gitDir, "refs", "heads", "pitwall"),
      join(gitDir, "logs", "refs", "heads", "pitwall"),
    ]);
  });

  it("opens each remote's tracking ref folders so the worker can push its branch", async () => {
    git(repo, "remote", "add", "origin", "https://example.com/repo.git");
    const { driver } = await started();
    const gitDir = realpathSync(join(repo, ".git"));
    expect(driver.writableRoots.slice(4)).toEqual([
      join(gitDir, "refs", "remotes", "origin", "pitwall"),
      join(gitDir, "logs", "refs", "remotes", "origin", "pitwall"),
    ]);
    expect(driver.writableRoots).not.toContain(join(gitDir, "config"));
  });

  it("runs a job without a dir in an empty scratch repo", async () => {
    const { job, driver } = await started({ dir: undefined, worker: "claude" });
    expect(job.dir).toBe(join(root, "jobs", job.id, "work"));
    expect(existsSync(join(job.dir, ".git"))).toBe(true);
    expect(driver.tool).toBe("claude");
    expect(driver.writableRoots).toEqual([]);
    expect(driver.started?.setup?.instructions).toBeUndefined();
    expect(existsSync(join(root, "jobs", job.id, "instructions.md"))).toBe(false);
  });

  it("tells a worker on a job branch how to publish it, in a file outside the worktree", async () => {
    const { job, driver } = await started();
    const file = join(root, "jobs", job.id, "instructions.md");
    const text = publishGuidance(`pitwall/${job.id}`, repo)!;
    expect(driver.started?.setup?.instructions).toEqual({ file, text });
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("picks a worker for auto from the usage readings", async () => {
    store.upsertWorker(worker("codex", [{ window: "5h", usedPercent: 90, resetsAt: later }]));
    const { job } = await started({ worker: "auto" });
    expect(job.worker).toBe("claude");
  });

  const refusals: [name: string, dir: () => string, code: string][] = [
    ["a dir outside every root", () => tmpdir(), "dir_not_allowed"],
    ["a dir that does not exist", () => join(root, "repos", "nope"), "dir_not_found"],
    ["a dir outside git", () => mkdirSync(join(root, "repos", "plain"), { recursive: true }) ?? join(root, "repos", "plain"), "not_a_repo"],
  ];
  it.each(refusals)("refuses %s and creates no job", async (_, dir, code) => {
    await expect(jobs.run(runRequest({ dir: dir() }))).rejects.toMatchObject({ code });
    expect(jobs.list()).toEqual([]);
    expect(drivers).toEqual([]);
  });
});

describe("driver events", () => {
  withJobs();

  it("records activity as events", async () => {
    const { job, driver } = await started();
    driver.emit({ type: "activity", at: now, kind: "tool", line: "$ npm test" });
    const events = await until(() => store.listEvents(job.id), (e) => e.length === 1, "event");
    expect(events[0]).toMatchObject({ job: job.id, at: now, kind: "tool", line: "$ npm test" });
  });

  it("merges limits into the worker row by window", async () => {
    store.upsertWorker(worker("codex", [{ window: "week", usedPercent: 40, resetsAt: later }, { window: "5h", usedPercent: 1, resetsAt: earlier }]));
    const { driver } = await started();
    driver.emit({ type: "limits", limits: [{ window: "5h", usedPercent: 12, resetsAt: later }] });
    const codex = await until(
      () => store.listWorkers().find((w) => w.id === "codex")!,
      (w) => w.limits.some((l) => l.usedPercent === 12),
      "limits",
    );
    expect(codex.limits).toEqual([
      { window: "week", usedPercent: 40, resetsAt: later },
      { window: "5h", usedPercent: 12, resetsAt: later },
    ]);
  });

  it("completes the job with the summary, every changed file, the diff and the branch", async () => {
    const { job, driver } = await started();
    writeFileSync(join(job.dir, "a.txt"), "a\n");
    git(job.dir, "add", "a.txt");
    git(job.dir, "commit", "-qm", "add a");
    writeFileSync(join(job.dir, "b.txt"), "b\n");
    writeFileSync(join(job.dir, "README.md"), "# app\nmore\n");
    driver.emit({ type: "turn-end", outcome: "completed", text: "Added a and b." });
    const done = await jobs.settled(job.id);
    expect(done.state).toBe("completed");
    expect(done.result).toMatchObject({ summary: "Added a and b.", files: ["README.md", "a.txt", "b.txt"], branch: `pitwall/${job.id}` });
    expect(done.result?.diff).toContain("+more");
    expect(done.result?.diff).toContain("+b");
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: "Added a and b.", from: { worker: job.id } }]);
    // The worker's own index is untouched: b.txt is still untracked.
    expect(git(job.dir, "status", "--porcelain")).toContain("?? b.txt");
  });

  it.each([
    ["failed", "failed"],
    ["canceled", "canceled"],
  ] as const)("ends the job as %s when the turn ends %s, and closes the process", async (outcome, state) => {
    const { job, driver } = await started();
    driver.emit({ type: "turn-end", outcome, text: "it broke" });
    expect((await jobs.settled(job.id)).state).toBe(state);
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: "it broke", from: { worker: job.id } }]);
    await until(() => driver.closed, Boolean, "close");
  });

  it("fails a job whose tool refused its login, says how to fix it, and reports the refusal once", async () => {
    const { job, driver } = await started({ worker: "claude" });
    driver.emit({ type: "turn-end", outcome: "failed", text: "Not logged in · Please run /login", loginRefused: true });
    const failed = await jobs.settled(job.id);
    expect(failed.state).toBe("failed");
    expect(failed.result?.summary).toBe("Claude Code could not use its sign-in on this computer, so the job did not run. Sign in again from the Pitwall dashboard, then send the job again.");
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: failed.result?.summary }]);
    expect(logins).toEqual([["claude", "rejected"]]);
    // The job is not retried: its process closes and no other run starts.
    await until(() => driver.closed, Boolean, "close");
    expect(drivers).toHaveLength(1);
  });

  it("reports a completed turn as a working login, and an ordinary failure as nothing", async () => {
    const first = await started();
    first.driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(first.job.id);
    const second = await started();
    second.driver.emit({ type: "turn-end", outcome: "failed", text: "Typecheck failed." });
    expect((await jobs.settled(second.job.id)).result?.summary).toBe("Typecheck failed.");
    expect(logins).toEqual([["codex", "valid"]]);
  });

  it("resumes when Claude handles a reply after the previous turn ends", async () => {
    const { job, driver } = await started({ worker: "claude" });
    await jobs.reply({ op: "reply", job: job.id, text: "also add docs", agent: "grok", wait: false });
    driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(job.id);
    driver.emit({ type: "activity", at: now, kind: "usage", line: "tokens total=10" });
    driver.emit({ type: "activity", at: now, kind: "message", child: "background", line: "late child output" });
    await until(() => store.listEvents(job.id), (e) => e.length === 2, "usage and child events");
    expect(jobs.get(job.id).state).toBe("completed");
    driver.emit({ type: "activity", at: now, kind: "message", line: "also doing the steer" });
    await working(job.id);
  });

  it("fails a working job whose process ends without a turn end", async () => {
    const { job, driver } = await started();
    await driver.close();
    const ended = await jobs.settled(job.id);
    expect(ended.state).toBe("failed");
    expect(ended.result?.summary).toMatch(/process ended/);
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: ended.result?.summary, from: { worker: job.id } }]);
  });

  it("fails the job when the worker cannot start", async () => {
    const failing = new Jobs({
      store,
      jobsDir: join(root, "jobs"),
      config: () => ({ roots: [join(root, "repos")] }),
      drivers: (tool, sandbox) =>
        Object.assign(new FakeDriver(tool, sandbox.writableRoots), {
          start: () => Promise.reject(new Error("spawn codex ENOENT")),
        }),
    });
    const job = await failing.run(runRequest());
    const ended = await failing.settled(job.id);
    expect(ended).toMatchObject({ state: "failed", result: { summary: "could not start the worker: spawn codex ENOENT" } });
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: ended.result?.summary, from: { worker: job.id } }]);
  });

  it("starts the worker with the loadout's setup and servers beside the bridge", async () => {
    const asked: string[] = [];
    const server = { name: "playwright", command: "npx", args: ["@playwright/mcp"], env: {} };
    const bridge = { name: "pitwall", command: "node", args: ["mcp.ts"], env: {} };
    const withLoadout = new Jobs({
      store,
      jobsDir: join(root, "jobs"),
      config: () => ({ roots: [join(root, "repos")] }),
      mcpServers: () => [bridge],
      setup: async (job, tool, jobDir) => {
        asked.push(`${job.id} ${tool} ${jobDir}`);
        const instructions = { file: join(jobDir, "loadout/AGENTS.md"), text: "Run the checks." };
        return { instructions, model: "opus", plugin: join(jobDir, "loadout/plugin"), mcpServers: [server] };
      },
      drivers: (tool, sandbox) => {
        const driver = new FakeDriver(tool, sandbox.writableRoots);
        drivers.push(driver);
        return driver;
      },
    });
    const job = await withLoadout.run(runRequest());
    await until(() => drivers.at(-1)?.started, Boolean, "the worker start");
    expect(asked).toEqual([`${job.id} codex ${join(root, "jobs", job.id)}`]);
    expect(lastDriver().started).toMatchObject({ mcpServers: [bridge, server], setup: { model: "opus", plugin: join(root, "jobs", job.id, "loadout/plugin") } });
    const text = `Run the checks.\n\n${publishGuidance(`pitwall/${job.id}`, repo)}`;
    expect(lastDriver().started?.setup?.instructions).toEqual({ file: join(root, "jobs", job.id, "instructions.md"), text });
    await withLoadout.stop(job.id);
  });
});

describe("reply", () => {
  withJobs();

  const reply = (job: Job, text: string) => jobs.reply({ op: "reply", job: job.id, text, agent: "grok", wait: false });

  it("steers a working job through the running process", async () => {
    const { job, driver } = await started();
    const after = await reply(job, "use green");
    expect(driver.sent).toEqual(["use green"]);
    expect(after.state).toBe("working");
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "steer", body: "use green", from: { agent: "grok" } }]);
  });

  it("continues a completed job in its process while it is still open", async () => {
    const { job, driver } = await started();
    driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(job.id);
    const after = await reply(job, "now add docs");
    expect(after.state).toBe("working");
    expect(driver.sent).toEqual(["now add docs"]);
    expect(drivers).toHaveLength(1);
  });

  it("resumes the session in a new process once the old one closed", async () => {
    const { job, driver } = await started();
    driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(job.id);
    await until(() => driver.closed, Boolean, "idle close");
    const file = join(root, "jobs", job.id, "instructions.md");
    writeFileSync(file, "stale");
    expect((await reply(job, "now add docs")).state).toBe("working");
    await until(() => drivers[1]?.started, Boolean, "a second process");
    expect(lastDriver().started).toMatchObject({ task: "now add docs", dir: job.dir, sessionId: driver.sessionId, mcpServers: [] });
    expect(lastDriver().started?.setup?.instructions).toEqual(driver.started?.setup?.instructions);
    expect(readFileSync(file, "utf8")).toBe(publishGuidance(`pitwall/${job.id}`, repo));
  });

  it("refuses a canceled job with job_closed", async () => {
    const { job } = await started();
    await jobs.stop(job.id);
    await expect(reply(job, "more")).rejects.toMatchObject({ code: "job_closed" });
  });
});

describe("stop", () => {
  withJobs();

  it("interrupts the worker, cancels the job and closes the process", async () => {
    const { job, driver } = await started();
    const stopped = await jobs.stop(job.id);
    expect(stopped.state).toBe("canceled");
    await jobs.stop(job.id);
    expect(store.listMessages(job.id)).toMatchObject([{ kind: "result", body: "Job canceled.", from: { worker: job.id } }]);
    expect(driver.interrupts).toBe(1);
    await until(() => driver.closed, Boolean, "close");
  });

  it("leaves a job that is not running as it is, so a second stop changes nothing", async () => {
    const { job, driver } = await started();
    driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    await jobs.settled(job.id);
    expect((await jobs.stop(job.id)).state).toBe("completed");
    expect((await jobs.stop(job.id)).state).toBe("completed");
    expect(driver.interrupts).toBe(0);
  });

  it("dismisses external jobs idempotently and hides them from status lists", async () => {
    const id = JobId.parse("untracked-codex-session");
    store.createJob({ id, requestedBy: AgentId.parse("codex_exec"), worker: WorkerId.parse("codex"),
      task: "External job", dir: "/workspace", untracked: true });
    store.updateJob(id, { move: "start" });
    const request = (body: unknown) => answer(jobs, JSON.stringify(body), new AbortController().signal, () => {},
      new Roots(pitwallPaths({ PITWALL_HOME: root }), store));
    expect(await request({ op: "status" })).toMatchObject({ ok: true, result: { jobs: [{ job_id: id }] } });
    const stop = { op: "stop", job: id };
    const dismissed = await request(stop);
    expect(dismissed).toMatchObject({ ok: true, result: { job_id: id, dismissed: true, state: "working" } });
    expect(await request(stop)).toEqual(dismissed);
    expect(await request({ op: "status" })).toMatchObject({ ok: true, result: { jobs: [] } });
  });

  it("reports an unknown job as job_not_found", async () => {
    await expect(jobs.stop("job-missing")).rejects.toBeInstanceOf(PitwallError);
    await expect(jobs.stop("job-missing")).rejects.toMatchObject({ code: "job_not_found" });
  });
});

describe("reconcile", () => {
  withJobs();

  it("fails jobs a previous daemon left running, and leaves untracked jobs alone", () => {
    const base = { requestedBy: AgentId.parse("grok"), worker: WorkerId.parse("codex"), task: "t", dir: repo };
    store.createJob({ ...base, id: JobId.parse("job-left") });
    store.updateJob(JobId.parse("job-left"), { move: "start" });
    store.createJob({ ...base, id: JobId.parse("job-untracked"), untracked: true });
    store.updateJob(JobId.parse("job-untracked"), { move: "start" });
    jobs.reconcile();
    expect(jobs.get("job-left")).toMatchObject({ state: "failed", result: { summary: "The Pitwall daemon stopped while this job ran." } });
    jobs.reconcile();
    const id = JobId.parse("job-left");
    expect(store.listMessages(id)).toMatchObject([{ kind: "result", from: { worker: id }, body: "The Pitwall daemon stopped while this job ran." }]);
    expect(jobs.get("job-untracked").state).toBe("working");
    expect(store.listWorkers().map((w) => w.id)).toEqual(["claude", "codex"]);
  });
});


describe("wait timeouts over the request boundary", () => {
  withJobs();
  const request = (body: unknown) => answer(jobs, JSON.stringify(body), new AbortController().signal, () => {}, new Roots(pitwallPaths({ PITWALL_HOME: root }), store));

  it("returns a coded error and the running job, then permits it to complete", async () => {
    const response = await request(runRequest({ wait: true, timeout: 0.01 }));
    expect(response).toMatchObject({ ok: false, error: { code: "wait_timeout", job: { state: expect.stringMatching(/^(submitted|working)$/), worker: "codex" } } });
    const job = jobs.list()[0]!;
    await working(job.id);
    expect(lastDriver().closed).toBe(false);
    expect(lastDriver().interrupts).toBe(0);
    lastDriver().emit({ type: "turn-end", outcome: "completed", text: "done" });
    expect((await jobs.settled(job.id)).state).toBe("completed");
  });

  it("bounds a reply wait without interrupting the turn", async () => {
    const { job, driver } = await started();
    const response = await request({ op: "reply", job: job.id, text: "continue", agent: "grok", wait: true, timeout: 0.01 });
    expect(response).toMatchObject({ ok: false, error: { code: "wait_timeout", job: { job_id: job.id, state: "working" } } });
    expect(driver.sent).toContain("continue");
    expect(driver.interrupts).toBe(0);
  });

  it("returns a settled job successfully before the deadline", async () => {
    const { job, driver } = await started();
    const response = request({ op: "reply", job: job.id, text: "finish", agent: "grok", wait: true, timeout: 1 });
    await until(() => driver.sent, (sent) => sent.includes("finish"), "reply delivery");
    driver.emit({ type: "turn-end", outcome: "completed", text: "done" });
    expect(await response).toMatchObject({ ok: true, result: { state: "completed" } });
  });

  it("rejects an invalid timeout over the socket schema too", async () => {
    for (const over of [{ wait: false, timeout: 1 }, { wait: true, timeout: -1 }, { wait: true, timeout: 2147484 }]) {
      expect(await request(runRequest(over))).toMatchObject({ ok: false, error: { code: "bad_args" } });
    }
    expect(jobs.list()).toHaveLength(0);
  });
});


describe("daemon shutdown", () => {
  withJobs();
  it("closes workers while preserving unfinished jobs for reconciliation", async () => {
    const { job, driver } = await started();
    await jobs.close();
    expect(driver.closed).toBe(true);
    expect(jobs.get(job.id).state).toBe("working");
    jobs.reconcile();
    expect(jobs.get(job.id).state).toBe("failed");
  });
});


describe("handoff parent", () => {
  withJobs();
  it("records an existing parent and rejects an unknown one before creating a job", async () => {
    const { job } = await started();
    const child = await jobs.run(runRequest({ parent: job.id }));
    expect(child.parent).toBe(job.id);
    const count = jobs.list().length;
    await expect(jobs.run(runRequest({ parent: "missing-parent" }))).rejects.toMatchObject({ code: "job_not_found" });
    expect(jobs.list()).toHaveLength(count);
  });
});


describe("job titles", () => {
  withJobs();
  const request = (body: unknown) => answer(jobs, JSON.stringify(body), new AbortController().signal, () => {}, new Roots(pitwallPaths({ PITWALL_HOME: root }), store));

  it("stores an explicit title with collapsed spaces and prints it, or a derived one, over the request boundary", async () => {
    const titled = await request({ ...runRequest(), title: "Fix the\nlogin   flake" });
    expect(titled).toMatchObject({ ok: true, result: { title: "Fix the login flake", task: "add a test" } });
    const stored = jobs.list().find((j) => j.title !== undefined)!;
    expect(stored.title).toBe("Fix the login flake");
    const untitled = await request({ ...runRequest(), task: "Add a test for parseDate. Then run the suite." });
    expect(untitled).toMatchObject({ ok: true, result: { title: "Add a test for parseDate" } });
    expect(jobs.list().filter((j) => j.title === undefined)).toHaveLength(1);
    expect(await request({ ...runRequest(), title: "x".repeat(121) })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
});

describe("stopping during startup", () => {
  withJobs();
  it("closes a worker whose start promise has not resolved", async () => {
    const driver = new FakeDriver("codex", []);
    let starting = false;
    driver.start = async () => { starting = true; await new Promise<void>(() => {}); };
    drivers.push(driver);
    jobs = new Jobs({ store, jobsDir: join(root, "jobs"), config: () => ({ roots: [repo] }), drivers: () => driver });
    const job = await jobs.run(runRequest());
    await until(() => starting, Boolean, "driver startup");
    expect((await jobs.stop(job.id)).state).toBe("canceled");
    await sleep(20);
    expect(driver.closed).toBe(true);
  });
});

describe("prune over the daemon request boundary", () => {
  withJobs();

  const request = (body: RequestOf<"prune"> | RequestOf<"reply">, bridge?: Bridge) =>
    answer(jobs, JSON.stringify(body), new AbortController().signal, () => {}, new Roots(pitwallPaths({ PITWALL_HOME: root }), store), bridge);
  const prune = (options: Partial<RequestOf<"prune">> = {}) =>
    request({ op: "prune", jobs: [], olderThan: 1, yes: true, force: false, agent: "grok", ...options });

  async function stopAfterTurn(run: Awaited<ReturnType<typeof started>>) {
    run.driver.emit({ type: "turn-end", outcome: "completed", text: "work is saved" });
    await jobs.settled(run.job.id);
    await until(() => run.driver.closed, Boolean, "idle close");
    return run.job;
  }

  function recordAge(job: Job, at = new Date(now.getTime() - 2 * 86_400_000)) {
    store.appendEvent({ id: EventId.parse(`${job.id}-last-event`), job: job.id, at, kind: "message", line: "last activity" });
  }

  const branch = (job: Job) => `pitwall/${job.id}`;
  const work = (job: Job) => join(root, "jobs", job.id, "work");
  const marker = (job: Job) => join(root, "jobs", job.id, "pruned.json");
  const skipped = (job: Job, reason: string) => ({ job_id: job.id, reason });
  const removed = (job: Job, ref: string | null = branch(job)) => ({ job_id: job.id, branch: ref, deleted_branch: ref !== null });

  it("previews a clean named job, removes its worktree and branch once, and preserves history", async () => {
    const job = await stopAfterTurn(await started({ dir: join(repo, "src") }));
    const other = await stopAfterTurn(await started());
    recordAge(job);
    writeFileSync(join(repo, ".git", "info", "exclude"), "node_modules/\n");
    mkdirSync(join(work(job), "node_modules"));
    writeFileSync(join(work(job), "node_modules", "package"), "ignored");
    const before = { job: jobs.get(job.id), messages: store.listMessages(job.id), events: store.listEvents(job.id) };
    const checkout = git(repo, "worktree", "list", "--porcelain");
    const targets = { jobs: [job.id, "job-unknown", job.id] };
    expect(await prune({ ...targets, yes: false })).toEqual({
      ok: true, result: { dry_run: true, removed: [removed(job)], skipped: [{ job_id: "job-unknown", reason: "not_found" }] },
    });
    expect(existsSync(work(job))).toBe(true);
    expect(existsSync(marker(job))).toBe(false);
    expect(git(repo, "worktree", "list", "--porcelain")).toBe(checkout);

    expect(await prune(targets)).toMatchObject({ ok: true, result: { dry_run: false, removed: [removed(job)] } });
    expect(existsSync(work(job))).toBe(false);
    expect(existsSync(marker(job))).toBe(true);
    expect(existsSync(work(other))).toBe(true);
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(work(job));
    expect(git(repo, "branch", "--list", branch(job))).toBe("");
    expect(await prune(targets)).toMatchObject({ ok: true, result: { removed: [], skipped: [skipped(job, "already pruned"), { job_id: "job-unknown", reason: "not_found" }] } });

    const bridge = new Bridge(store, pitwallPaths({ PITWALL_HOME: root }), jobs, () => {});
    try {
      expect(await request({ op: "reply", job: job.id, text: "resume", agent: "grok", wait: false }, bridge)).toMatchObject({
        ok: false, error: { code: "folder_pruned" },
      });
    } finally {
      await bridge.close();
    }
    expect({ job: jobs.get(job.id), messages: store.listMessages(job.id), events: store.listEvents(job.id) }).toEqual(before);
  });

  it("protects dirty work and unpublished commits, and accepts a tip in a remote-tracking ref", async () => {
    const job = await stopAfterTurn(await started());
    writeFileSync(join(work(job), "new.txt"), "work");
    expect(await prune({ olderThan: 0 })).toMatchObject({ result: { skipped: [skipped(job, "uncommitted or untracked changes")] } });
    git(work(job), "add", "new.txt");
    git(work(job), "commit", "-qm", "new work");
    expect(await prune({ olderThan: 0 })).toMatchObject({ result: { skipped: [skipped(job, "unpushed commits")] } });
    expect(existsSync(work(job))).toBe(true);
    expect(await prune({ olderThan: 0, force: true })).toMatchObject({ result: { removed: [removed(job)] } });

    const pushed = await stopAfterTurn(await started());
    git(work(pushed), "commit", "--allow-empty", "-qm", "published work");
    git(repo, "update-ref", "refs/remotes/origin/published", branch(pushed));
    expect(await prune({ jobs: [pushed.id], olderThan: 0 })).toMatchObject({ result: { removed: [removed(pushed)] } });
    expect(existsSync(work(pushed))).toBe(false);
    expect(git(repo, "branch", "--list", branch(pushed))).toBe("");
    expect(git(repo, "rev-parse", "--verify", "refs/remotes/origin/published")).toMatch(/[a-f0-9]{40}/);
  });

  it("skips a working job, an unanswered question, and a completed job with an open worker even with force", async () => {
    const waiting = await started();
    jobs.requireInput(waiting.job.id);
    const running = await started();
    const idle = await started();
    // Keep the idle process available until the check completes.
    store.updateJob(idle.job.id, { move: "complete" });
    const ids = [waiting.job.id, running.job.id, idle.job.id];
    expect(await prune({ jobs: ids, olderThan: 0, force: true })).toMatchObject({
      result: { removed: [], skipped: [waiting, running, idle].map(({ job }) => skipped(job, "job has a live run")) },
    });
    for (const { job } of [waiting, running, idle]) expect(existsSync(work(job))).toBe(true);
  });

  it("retries branch cleanup after Git has already removed the worktree", async () => {
    const job = await stopAfterTurn(await started());
    const main = git(repo, "branch", "--show-current").trim();
    git(work(job), "checkout", "--detach");
    git(repo, "checkout", branch(job));

    const options = { jobs: [job.id], olderThan: 0 };
    expect(await prune(options)).toMatchObject({ result: { skipped: [skipped(job, "could not inspect or remove job folder")] } });
    expect(existsSync(work(job))).toBe(false);
    expect(await request({ op: "reply", job: job.id, text: "resume", agent: "grok", wait: false })).toMatchObject({
      ok: false, error: { code: "folder_pruned" },
    });

    git(repo, "checkout", main);
    expect(await prune(options)).toMatchObject({ result: { removed: [removed(job)] } });
    expect(git(repo, "branch", "--list", branch(job))).toBe("");
    expect(await prune(options)).toMatchObject({ result: { skipped: [skipped(job, "already pruned")] } });
  });

  it("applies the default age to named jobs and requires force for scratch folders", async () => {
    const young = await stopAfterTurn(await started());
    recordAge(young);
    store.appendEvent({ id: EventId.parse("newest"), job: young.id, at: now, kind: "message", line: "recent" });
    store.appendEvent({ id: EventId.parse("late-insert"), job: young.id, at: earlier, kind: "message", line: "older event received later" });
    const scratch = await stopAfterTurn(await started({ dir: undefined }));
    writeFileSync(join(work(scratch), "output"), "scratch output");
    utimesSync(work(scratch), now, now);
    expect(await prune({ jobs: [young.id, scratch.id], force: true })).toMatchObject({
      result: { skipped: [skipped(young, "job is too recent"), skipped(scratch, "job is too recent")] },
    });
    expect(await prune({ jobs: [scratch.id], olderThan: 0 })).toMatchObject({
      result: { skipped: [skipped(scratch, "scratch folder requires --force")] },
    });
    expect(await prune({ jobs: [scratch.id], olderThan: 0, force: true })).toMatchObject({ result: { removed: [removed(scratch, null)] } });
    expect(existsSync(work(scratch))).toBe(false);
    expect(existsSync(work(young))).toBe(true);
  });
});

describe("tool maintenance", () => {
  withJobs();

  it("waits for an existing process to close and holds new starts on that tool", async () => {
    const { job, driver } = await started({ dir: undefined });
    expect(jobs.reserveTool("codex", async () => { throw new Error("must remain queued"); })).toBeUndefined();
    await jobs.stop(job.id);
    await until(() => driver.closed, Boolean, "the driver to close");

    let finish = () => {};
    const update = new Promise<void>((resolve) => { finish = resolve; });
    const reserved = jobs.reserveTool("codex", () => update);
    expect(reserved).toBeDefined();
    try {
      const waiting = await jobs.run(runRequest({ dir: undefined }));
      await started({ worker: "claude", dir: undefined });
      expect(jobs.get(waiting.id).state).toBe("submitted");
      expect(drivers.map((item) => item.tool)).toEqual(["codex", "claude"]);
      finish();
      await reserved;
      await working(waiting.id);
    } finally {
      finish();
    }
  });
});
