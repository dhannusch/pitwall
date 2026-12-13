import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobId, type Job } from "@pitwall/protocol";
import { Store } from "../store/store.ts";
import { openTailer, startTailer, type Tailer, type TailerOptions } from "./tailer.ts";

const claudeSession = "7d3f0c2e-1a4b-4c5d-8e9f-0a1b2c3d4e5f";
const codexSession = "01a22f26-1ed1-7dd2-b7fd-0123456789ab";
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.jsonl`, import.meta.url));
const claudeLog = fixture("claude-session");
const codexLog = fixture("codex-rollout");

let dir: string;
let dbPath: string;
let store: Store;
let claudeFile: string;
let codexFile: string;
const open: Tailer[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pitwall-tailer-"));
  dbPath = join(dir, "store.db");
  store = Store.open(dbPath);
  claudeFile = join(dir, "claude", "-work-demo", `${claudeSession}.jsonl`);
  codexFile = join(dir, "codex", "2026", "11", "30", `rollout-2026-11-30T05-00-00-${codexSession}.jsonl`);
  for (const file of [claudeFile, codexFile]) mkdirSync(dirname(file), { recursive: true });
});

afterEach(() => {
  for (const tailer of open.splice(0)) tailer.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function tailer(options: Partial<TailerOptions> = {}): Tailer {
  const opened = openTailer({
    store,
    dbPath,
    roots: { claude: join(dir, "claude"), codex: join(dir, "codex") },
    isTracked: () => false,
    since: new Date(0),
    settleMs: 0,
    onError: (error) => {
      throw error;
    },
    ...options,
  });
  open.push(opened);
  return opened;
}

const reopen = (options: Partial<TailerOptions> = {}) => {
  open.pop()?.close();
  return tailer(options);
};

const claudeJob = `untracked-claude-${claudeSession}`;
const codexJob = `untracked-codex-${codexSession}`;
const lines = (job: string) => store.listEvents(job as Job["id"]).map((e) => `${e.kind} ${e.line}`);
const ids = (job: string) => store.listEvents(job as Job["id"]).map((e) => e.id);

const claudeEvents = [
  "message user: Add a hello function and test it",
  "tool Write /work/demo/hello.js",
  "file /work/demo/hello.js",
  "tool Bash node test.js",
  "message Done — hello() returns 'hello' ✓",
  "message user: Now say bye",
  "message Bye!",
];
const codexEvents = [
  "message user: Create hello.js",
  "tool exit 0 $ ls",
  "file add /work/demo/hello.js",
  "message Created hello.js.",
  "message user: and a test",
  "message turn aborted (interrupted)",
];

describe("tailer", () => {
  it("turns one log from each tool into an untracked job with its events and limits", async () => {
    writeFileSync(claudeFile, claudeLog);
    writeFileSync(codexFile, codexLog);
    await tailer().scan();

    expect(store.listJobs()).toEqual([
      {
        id: claudeJob,
        requestedBy: "cli",
        worker: "claude",
        task: "Add a hello function and test it",
        dir: "/work/demo",
        sessionId: claudeSession,
        state: "completed",
        untracked: true,
      },
      {
        id: codexJob,
        requestedBy: "codex_exec",
        worker: "codex",
        task: "Create hello.js",
        dir: "/work/demo",
        sessionId: codexSession,
        state: "completed",
        untracked: true,
      },
    ]);
    expect(lines(claudeJob)).toEqual(claudeEvents);
    expect(lines(codexJob)).toEqual(codexEvents);
    expect(store.listEvents(claudeJob as Job["id"])[0]?.at).toEqual(new Date("2026-11-30T10:00:00.020Z"));
    expect(store.listWorkers().find((w) => w.tool === "codex")?.limits).toEqual([
      { window: "5h", usedPercent: 14, resetsAt: new Date(1796054400 * 1000) },
      { window: "week", usedPercent: 7, resetsAt: new Date(1796544000 * 1000) },
    ]);
  });

  it.each(["claude", "codex"] as const)("ages an unchanged %s log to idle and follows resumed work", async (tool) => {
    const file = tool === "claude" ? claudeFile : codexFile;
    const id = JobId.parse(tool === "claude" ? claudeJob : codexJob);
    const log = (tool === "claude" ? claudeLog : codexLog).toString();
    const end = tool === "claude" ? '"stop_reason":"end_turn"' : '"type":"task_complete"';
    const rows = log.trimEnd().split("\n");
    const turnEnd = rows.findIndex((row) => row.includes(end));
    expect(turnEnd).toBeGreaterThan(0);
    writeFileSync(file, rows.slice(0, turnEnd).join("\n") + "\n");
    const clock = vi.spyOn(Date, "now");
    try {
      const now = Date.now();
      const t = tailer();
      await t.scan();
      expect(store.getJob(id)?.state).toBe("working");
      clock.mockReturnValue(now + 16 * 60_000);
      await t.scan();
      expect(store.getJob(id)?.state).toBe("idle");
      await reopen().scan();
      expect(store.getJob(id)?.state).toBe("idle");

      clock.mockReturnValue(now);
      const resumed = tool === "claude"
        ? JSON.stringify({ type: "user", message: { content: "Continue" } })
        : JSON.stringify({ type: "event_msg", payload: { type: "task_started" } });
      appendFileSync(file, resumed + "\n");
      await reopen().scan();
      expect(store.getJob(id)?.state).toBe("working");

      appendFileSync(file, rows.slice(turnEnd).join("\n") + "\n");
      clock.mockReturnValue(now + 16 * 60_000);
      await reopen().scan();
      expect(store.getJob(id)?.state).toBe("completed");
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["claude", "codex"] as const)("keeps a %s session working while its log is still being written", async (tool) => {
    const file = tool === "claude" ? claudeFile : codexFile;
    const id = JobId.parse(tool === "claude" ? claudeJob : codexJob);
    const log = (tool === "claude" ? claudeLog : codexLog).toString();
    const end = tool === "claude" ? '"stop_reason":"end_turn"' : '"type":"task_complete"';
    const rows = log.trimEnd().split("\n");
    writeFileSync(file, rows.slice(0, rows.findIndex((row) => row.includes(end))).join("\n") + "\n");
    const clock = vi.spyOn(Date, "now");
    try {
      const now = Date.now();
      const t = tailer();
      await t.scan();
      expect(store.getJob(id)?.state).toBe("working");
      clock.mockReturnValue(now + 14 * 60_000);
      await t.scan();
      expect(store.getJob(id)?.state).toBe("working");
      // The log was last written 10 minutes before this scan, so the job is still live 16 minutes in.
      utimesSync(file, new Date(now + 6 * 60_000), new Date(now + 6 * 60_000));
      clock.mockReturnValue(now + 16 * 60_000);
      await t.scan();
      expect(store.getJob(id)?.state).toBe("working");
      clock.mockReturnValue(now + 22 * 60_000);
      await t.scan();
      expect(store.getJob(id)?.state).toBe("idle");
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps a dismissed job hidden when its log grows across a restart", async () => {
    writeFileSync(codexFile, codexLog);
    await tailer().scan();
    const id = JobId.parse(codexJob);
    store.updateJob(id, { dismissed: true });
    appendFileSync(codexFile, codexLog);
    await reopen().scan();
    expect(store.getJob(id)).toMatchObject({ dismissed: true, state: "completed" });
    expect(lines(codexJob)).toEqual(codexEvents);
    expect(readFileSync(codexFile)).toEqual(Buffer.concat([codexLog, codexLog]));
  });

  it("files limits on the worker already registered for the tool", async () => {
    store.upsertWorker({ id: "codex-plus" as never, tool: "codex", plan: "plus", login: "ok", limits: [] });
    writeFileSync(codexFile, codexLog);
    await tailer().scan();

    expect(store.getJob(codexJob as Job["id"])?.worker).toBe("codex-plus");
    expect(store.listWorkers().map((w) => [w.id, w.limits.length])).toEqual([["codex-plus", 2]]);
  });

  it("reads a log appended in pieces, with lines split across writes, and records each event once", async () => {
    const t = tailer();
    const log = claudeLog;
    // Cut inside the multibyte dash of the "Done —" line, and at several other points mid-line.
    const dash = log.indexOf("—") + 1;
    const cuts = [0, 150, 700, 1801, dash, dash + 40, log.length - 10, log.length];
    const states: string[] = [];
    for (const [from, to] of cuts.slice(0, -1).map((c, i) => [c, cuts[i + 1] ?? c])) {
      appendFileSync(claudeFile, log.subarray(from, to));
      await t.scan();
      states.push(store.getJob(claudeJob as Job["id"])?.state ?? "none");
    }

    expect(lines(claudeJob)).toEqual(claudeEvents);
    expect(new Set(ids(claudeJob)).size).toBe(claudeEvents.length);
    expect(states).toContain("working");
    expect(states.at(-1)).toBe("completed");
  });

  it("writes nothing new after a restart from saved offsets", async () => {
    writeFileSync(claudeFile, claudeLog);
    writeFileSync(codexFile, codexLog);
    await tailer().scan();
    const before = { jobs: store.listJobs(), claude: ids(claudeJob), codex: ids(codexJob), workers: store.listWorkers() };

    await reopen().scan();
    await reopen().scan();

    expect({ jobs: store.listJobs(), claude: ids(claudeJob), codex: ids(codexJob), workers: store.listWorkers() }).toEqual(before);
  });

  it("writes nothing new when the saved offsets are lost and every line is read again", async () => {
    const statePath = join(dir, "tailer-state.db");
    writeFileSync(claudeFile, claudeLog);
    writeFileSync(codexFile, codexLog);
    await tailer({ dbPath: statePath }).scan();
    const before = { jobs: store.listJobs(), claude: ids(claudeJob), codex: ids(codexJob) };

    open.pop()?.close();
    rmSync(statePath);
    await tailer({ dbPath: statePath }).scan();

    expect({ jobs: store.listJobs(), claude: ids(claudeJob), codex: ids(codexJob) }).toEqual(before);
  });

  it("only reads new lines after a restart", async () => {
    const [first = "", ...rest] = claudeLog.toString().split(/(?<=\n)/);
    const cut = rest.findIndex((line) => line.includes("Now say bye"));
    writeFileSync(claudeFile, first + rest.slice(0, cut).join(""));
    await tailer().scan();
    expect(lines(claudeJob)).toEqual(claudeEvents.slice(0, 5));

    appendFileSync(claudeFile, rest.slice(cut).join(""));
    await reopen().scan();
    expect(lines(claudeJob)).toEqual(claudeEvents);
  });

  it("skips a session Pitwall started, now and after it grows", async () => {
    writeFileSync(claudeFile, claudeLog.subarray(0, claudeLog.indexOf("Bash")));
    writeFileSync(codexFile, codexLog);
    const isTracked = vi.fn((session: string) => session === claudeSession);
    const t = tailer({ isTracked });
    await t.scan();
    appendFileSync(claudeFile, claudeLog.subarray(claudeLog.indexOf("Bash")));
    await t.scan();
    await reopen({ isTracked: () => false }).scan();

    expect(store.listJobs().map((j) => j.id)).toEqual([codexJob]);
    expect(isTracked).toHaveBeenCalledWith(claudeSession);
  });

  it("waits for a new log to settle before deciding it", async () => {
    writeFileSync(claudeFile, claudeLog);
    const t = tailer({ settleMs: 200 });
    await t.scan();
    expect(store.listJobs()).toEqual([]);

    await sleep(250);
    await t.scan();
    expect(store.listJobs().map((j) => j.id)).toEqual([claudeJob]);
  });

  it("waits for the first prompt before creating a job", async () => {
    const prompt = claudeLog.indexOf('"type":"user","message":{"role":"user","content":"Add');
    writeFileSync(claudeFile, claudeLog.subarray(0, prompt));
    const t = tailer();
    await t.scan();
    expect(store.listJobs()).toEqual([]);

    appendFileSync(claudeFile, claudeLog.subarray(prompt));
    await t.scan();
    expect(lines(claudeJob)).toEqual(claudeEvents);
  });

  it("ignores logs last written before its first start until they change", async () => {
    writeFileSync(claudeFile, claudeLog);
    const old = new Date("2026-11-01T00:00:00Z");
    utimesSync(claudeFile, old, old);
    const t = tailer({ since: new Date("2026-11-29T00:00:00Z") });
    await t.scan();
    expect(store.listJobs()).toEqual([]);

    appendFileSync(claudeFile, "\n");
    await t.scan();
    expect(lines(claudeJob)).toEqual(claudeEvents);
  });

  it("leaves subagent transcripts and other files alone", async () => {
    const subagent = join(dirname(claudeFile), claudeSession, "subagents", "agent-a1.jsonl");
    mkdirSync(dirname(subagent), { recursive: true });
    writeFileSync(subagent, claudeLog);
    writeFileSync(join(dirname(codexFile), "notes.jsonl"), codexLog);
    await tailer().scan();

    expect(store.listJobs()).toEqual([]);
  });

  it("polls until stopped", async () => {
    const stop = startTailer({
      store,
      dbPath,
      roots: { claude: join(dir, "claude") },
      isTracked: () => false,
      since: new Date(0),
      settleMs: 0,
      pollMs: 10,
    });
    writeFileSync(claudeFile, claudeLog);
    await vi.waitFor(() => expect(store.getJob(claudeJob as Job["id"])?.state).toBe("completed"));
    await stop();
    expect(lines(claudeJob)).toEqual(claudeEvents);
  });
});
