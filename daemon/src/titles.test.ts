import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentId, JobId, WorkerId, jobTitle, type Worker } from "@pitwall/protocol";
import { Store } from "./store/store.ts";
import { Titles, cleanTitle, cliGenerate, needsGeneration, titleCommand, type Generate } from "./titles.ts";

const LONG = "Redesign how a job's prompt is presented in the Pitwall dashboard. The list rows show the raw prompt.\n\n- one\n- two";
let root: string;
let store: Store;
let titles: Titles | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pitwall-titles-"));
  store = Store.open(join(root, "store.db"));
  for (const tool of ["claude", "codex"] as const) store.upsertWorker(worker(tool));
});
afterEach(async () => {
  await titles?.close();
  titles = undefined;
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const worker = (tool: Worker["tool"], login: Worker["login"] = "ok"): Worker => ({ id: WorkerId.parse(tool), tool, plan: "unknown", login, limits: [] });
let count = 0;
const job = (over: { task?: string; title?: string; worker?: string } = {}) => store.createJob({
  id: JobId.parse(`job-${++count}`), requestedBy: AgentId.parse("grok"), worker: WorkerId.parse(over.worker ?? "claude"),
  task: over.task ?? LONG, dir: "/repo", ...(over.title === undefined ? {} : { title: over.title }),
});
const make = (generate: Generate, over: Partial<ConstructorParameters<typeof Titles>[0]> = {}) =>
  (titles = new Titles({ store, generate, enabled: () => true, pollMs: 60_000, ...over }));
const state = (id: string) => (store.database.prepare("SELECT state FROM job_titles WHERE job = ?").get(id) as { state: string } | undefined)?.state;

describe("Titles", () => {
  it("fills in a generated title after the job exists, without blocking, and only once", async () => {
    let finish!: (title: string) => void;
    const calls: [string, string][] = [];
    const service = make((tool, task) => { calls.push([tool, task]); return new Promise((resolve) => (finish = resolve)); });
    const { id } = job({ worker: "codex" });
    service.tick();
    expect(calls).toEqual([["codex", LONG]]);
    // Until the title arrives, readers show the derived one.
    expect(store.getJob(id)!.generatedTitle).toBeUndefined();
    expect(jobTitle(store.getJob(id)!)).toBe("Redesign how a job's prompt is presented in the Pitwall dashboard");
    expect(state(id)).toBe("pending");
    finish("\"Redesign job prompt display.\"\n");
    await service.idle();
    expect(store.getJob(id)!.generatedTitle).toBe("Redesign job prompt display");
    expect(jobTitle(store.getJob(id)!)).toBe("Redesign job prompt display");
    expect(state(id)).toBe("done");
    service.tick();
    await service.idle();
    expect(calls).toHaveLength(1);
  });

  it("keeps an explicit title first and skips short tasks, without calling the tool", async () => {
    let calls = 0;
    const service = make(async () => { calls++; return "Generated"; });
    const titled = job({ title: "Fix login flake" });
    const short = job({ task: "Reply with exactly: ok" });
    service.tick();
    await service.idle();
    expect(calls).toBe(0);
    expect(jobTitle(store.getJob(titled.id)!)).toBe("Fix login flake");
    expect(jobTitle(store.getJob(short.id)!)).toBe("Reply with exactly: ok");
    expect([state(titled.id), state(short.id)]).toEqual(["skipped", "skipped"]);
  });

  it("falls back to the derived title silently when generation fails, and does not retry", async () => {
    let calls = 0;
    const service = make(async () => { calls++; throw new Error("not signed in"); });
    const { id } = job();
    service.tick();
    await service.idle();
    service.tick();
    await service.idle();
    expect(calls).toBe(1);
    expect(state(id)).toBe("failed");
    expect(store.getJob(id)!.generatedTitle).toBeUndefined();
    expect(jobTitle(store.getJob(id)!)).toBe("Redesign how a job's prompt is presented in the Pitwall dashboard");
  });

  it("treats an answer that is not a title as a failure", async () => {
    const service = make(async () => "\n\n");
    const { id } = job();
    service.tick();
    await service.idle();
    expect(state(id)).toBe("failed");
  });

  it("aborts a call that passes the timeout", async () => {
    let aborted = false;
    const service = make((_tool, _task, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); });
    }), { timeoutMs: 20 });
    const { id } = job();
    service.tick();
    await service.idle();
    expect(aborted).toBe(true);
    expect(state(id)).toBe("failed");
    expect(store.getJob(id)!.generatedTitle).toBeUndefined();
  });

  it("runs at most `concurrency` calls at once", async () => {
    let inFlight = 0, peak = 0;
    const service = make(async () => { inFlight++; peak = Math.max(peak, inFlight); await sleep(10); inFlight--; return "A title"; }, { concurrency: 2 });
    const ids = [job(), job(), job(), job()].map((j) => j.id);
    service.tick();
    expect(ids.filter((id) => state(id) === "pending")).toHaveLength(2);
    await service.idle();
    service.tick();
    await service.idle();
    expect(peak).toBe(2);
    expect(ids.map(state)).toEqual(["done", "done", "done", "done"]);
  });

  it("rests a tool after repeated failures, then tries again", async () => {
    let clock = 0, calls = 0;
    const service = make(async () => { calls++; throw new Error("down"); }, { maxFailures: 2, restMs: 1000, now: () => clock });
    for (let i = 0; i < 3; i++) job();
    for (let i = 0; i < 3; i++) { service.tick(); await service.idle(); }
    expect(calls).toBe(2);
    clock = 1001;
    service.tick();
    await service.idle();
    expect(calls).toBe(3);
  });

  it("waits for a tool login, skips dismissed jobs, and does nothing while turned off", async () => {
    let calls = 0, enabled = false;
    store.upsertWorker(worker("claude", "expired"));
    const service = make(async () => { calls++; return "A title"; }, { enabled: () => enabled });
    const { id } = job();
    const dismissed = job({ worker: "codex" });
    store.updateJob(dismissed.id, { dismissed: true });
    service.tick();
    enabled = true;
    service.tick();
    await service.idle();
    expect(calls).toBe(0);
    expect(state(id)).toBeUndefined();
    store.upsertWorker(worker("claude"));
    service.tick();
    await service.idle();
    expect(calls).toBe(1);
    expect(state(dismissed.id)).toBeUndefined();
  });

  it("does not repeat an attempt a previous daemon left unfinished", async () => {
    const first = make(() => new Promise(() => {}));
    const { id } = job();
    first.tick();
    expect(state(id)).toBe("pending");
    titles = undefined;
    let calls = 0;
    make(async () => { calls++; return "A title"; }).tick();
    expect(state(id)).toBe("failed");
    expect(calls).toBe(0);
  });
});

describe("title helpers", () => {
  it.each([
    ["Redesign job prompt display", "Redesign job prompt display"],
    ["\"Fix login flake.\"", "Fix login flake"],
    ["Title: **Fix login flake**", "Fix login flake"],
    ["# Fix login flake\nExtra words", "Fix login flake"],
    ["<script>alert(1)</script>", undefined],
    ["", undefined],
  ])("cleans %j", (raw, title) => {
    expect(cleanTitle(raw)).toBe(title);
  });

  it("only generates for tasks a title would improve", () => {
    expect(needsGeneration("Reply with exactly: ok")).toBe(false);
    expect(needsGeneration(LONG)).toBe(true);
    expect(needsGeneration("Short first line\nsecond line")).toBe(true);
  });

  it("runs each tool without tools, saved sessions or user config", () => {
    expect(titleCommand("claude")).toEqual(expect.arrayContaining(["-p", "--tools", "", "--no-session-persistence", "--strict-mcp-config", "--model", "haiku"]));
    expect(titleCommand("codex")).toEqual(expect.arrayContaining(["exec", "--ephemeral", "--ignore-user-config", "--sandbox", "read-only"]));
  });
});

describe("cliGenerate", () => {
  const script = (body: string) => {
    const path = join(root, `fake-${++count}.mjs`);
    writeFileSync(path, body);
    return () => [process.execPath, path];
  };
  const run = (commands: () => string[], timeoutMs = 5000) =>
    cliGenerate({ dir: join(root, "titles"), commands })("claude", "Fix the bug", AbortSignal.timeout(timeoutMs));

  it("sends the prompt on stdin from a scratch folder and drops login tokens from the environment", async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "sk-ant-oat01-never";
    try {
      const out = await run(script(`let input = ""; process.stdin.on("data", d => input += d).on("end", () =>
        console.log(JSON.stringify({ cwd: process.cwd(), token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, task: input.includes("<task>\\nFix the bug\\n</task>") })));`));
      expect(JSON.parse(out)).toEqual({ cwd: join(root, "titles"), token: null, task: true });
    } finally {
      delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    }
  });

  it("rejects on a failed exit or a timeout", async () => {
    await expect(run(script("process.exit(3)"))).rejects.toThrow(/exited 3/);
    await expect(run(script("setTimeout(() => {}, 10000)"), 50)).rejects.toThrow();
  });
});
