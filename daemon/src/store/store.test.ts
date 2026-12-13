import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AgentId,
  EventId,
  JobId,
  JobState,
  MessageId,
  WorkerId,
  type Event,
  type Message,
  type Worker,
} from "@pitwall/protocol";
import { Store, UnknownJob, type NewJob } from "./store.ts";
import { IllegalMove, jobMoves, type JobMove } from "./transitions.ts";

let dir: string;
let path: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pitwall-store-"));
  path = join(dir, "store.db");
  store = Store.open(path);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const worker: Worker = {
  id: WorkerId.parse("codex-plus"),
  tool: "codex",
  plan: "plus",
  login: "ok",
  limits: [{ window: "5h", usedPercent: 6, resetsAt: new Date("2026-11-30T20:00:00.000Z") }],
};

let jobCount = 0;
const newJob = (): NewJob => ({
  id: JobId.parse(`job-${++jobCount}`),
  requestedBy: AgentId.parse("grok"),
  worker: worker.id,
  task: "add a test",
  dir: "/repo",
});

const messageFor = (job: JobId): Message => ({
  id: MessageId.parse(`${job}-msg`),
  job,
  from: { agent: AgentId.parse("grok") },
  kind: "steer",
  body: "green instead",
  at: new Date("2026-11-30T19:00:00.000Z"),
});

const eventFor = (job: JobId): Event => ({
  id: EventId.parse(`${job}-evt`),
  job,
  at: new Date("2026-11-30T19:00:01.000Z"),
  kind: "file",
  line: "add color.txt",
});

const isMove = (name: string): name is JobMove => Object.hasOwn(jobMoves, name);
const moves = Object.keys(jobMoves).filter(isMove);
const edge = (move: JobMove): { from: readonly JobState[]; to: JobState } => jobMoves[move];

const pathTo = new Map<JobState, readonly JobMove[]>();
const queue: [JobState, readonly JobMove[]][] = [["submitted", []]];
for (const [state, path] of queue) {
  if (pathTo.has(state)) continue;
  pathTo.set(state, path);
  for (const move of moves) {
    if (edge(move).from.includes(state)) queue.push([edge(move).to, [...path, move]]);
  }
}

const jobIn = (state: JobState) => {
  const { id } = store.createJob(newJob());
  for (const move of pathTo.get(state) ?? []) store.updateJob(id, { move });
  return id;
};

const cases = JobState.options.flatMap((state) =>
  moves.map((move) => {
    const { from, to } = edge(move);
    const outcome = from.includes(state) ? "legal" : to === state ? "a replay" : "illegal";
    return { state, move, to, outcome };
  }),
);

describe("job moves", () => {
  it("reach every state from submitted", () => {
    expect(new Set(pathTo.keys())).toEqual(new Set(JobState.options));
  });

  it.each(cases.filter((c) => c.outcome !== "illegal"))("$move from $state is $outcome", ({ state, move, to }) => {
    const id = jobIn(state);
    expect(store.updateJob(id, { move }).state).toBe(to);
    expect(store.getJob(id)?.state).toBe(to);
  });

  it.each(cases.filter((c) => c.outcome === "illegal"))("$move from $state is illegal", ({ state, move }) => {
    const id = jobIn(state);
    expect(() => store.updateJob(id, { move })).toThrow(IllegalMove);
    expect(store.getJob(id)?.state).toBe(state);
  });

  it("leave completed only by resume, and never leave canceled or failed", () => {
    const exits = (state: JobState) => moves.filter((move) => edge(move).from.includes(state));
    expect(exits("completed")).toEqual(["resume"]);
    expect(exits("canceled")).toEqual([]);
    expect(exits("failed")).toEqual([]);
  });

  it("resume a completed job, which cannot start again", () => {
    const id = jobIn("completed");
    expect(() => store.updateJob(id, { move: "start" })).toThrow(IllegalMove);
    expect(store.updateJob(id, { move: "resume" }).state).toBe("working");
  });

  it("write no fields when the move is illegal", () => {
    const id = jobIn("completed");
    expect(() => store.updateJob(id, { move: "start", sessionId: "other" })).toThrow(IllegalMove);
    expect(store.getJob(id)?.sessionId).toBeUndefined();
  });

  it("throw UnknownJob for a job that was never created", () => {
    expect(() => store.updateJob(JobId.parse("nope"), { move: "start" })).toThrow(UnknownJob);
  });
});

describe("store", () => {
  it("keeps one row when the same message is written twice", () => {
    const { id } = store.createJob(newJob());
    store.appendMessage(messageFor(id));
    store.appendMessage(messageFor(id));
    expect(store.listMessages(id)).toEqual([messageFor(id)]);
  });

  it("keeps one row when the same event is written twice", () => {
    const { id } = store.createJob(newJob());
    store.appendEvent(eventFor(id));
    store.appendEvent(eventFor(id));
    expect(store.listEvents(id)).toEqual([eventFor(id)]);
  });

  it("leaves a job alone when its create is replayed", () => {
    const job = newJob();
    store.createJob(job);
    store.updateJob(job.id, { move: "start", sessionId: "s-1" });
    expect(store.createJob(job)).toMatchObject({ state: "working", sessionId: "s-1" });
    expect(store.listJobs()).toHaveLength(1);
  });

  it("replaces a worker on upsert", () => {
    store.upsertWorker(worker);
    store.upsertWorker({ ...worker, login: "expired" });
    expect(store.listWorkers()).toEqual([{ ...worker, login: "expired" }]);
  });

  it("keeps everything after reopening", () => {
    const { id } = store.createJob(newJob());
    store.updateJob(id, { move: "start", sessionId: "s-1" });
    store.upsertWorker(worker);
    store.appendMessage(messageFor(id));
    store.appendEvent(eventFor(id));
    const before = store.getJob(id);
    store.close();

    store = Store.open(path);
    expect(store.getJob(id)).toEqual(before);
    expect(store.listWorkers()).toEqual([worker]);
    expect(store.listMessages(id)).toEqual([messageFor(id)]);
    expect(store.listEvents(id)).toEqual([eventFor(id)]);

    const result = { summary: "done", files: ["color.txt"] };
    expect(store.updateJob(id, { move: "complete", result })).toMatchObject({ state: "completed", result });
  });
});


describe("durable change feed", () => {
  it("records committed writes in order and drops repeated idempotent writes", () => {
    store.upsertWorker(worker);
    store.upsertWorker(worker);
    const job = store.createJob(newJob());
    store.createJob(job);
    store.updateJob(job.id, { move: "start" });
    store.appendMessage(messageFor(job.id));
    store.appendMessage(messageFor(job.id));
    store.appendEvent(eventFor(job.id));
    store.appendEvent(eventFor(job.id));
    const changes = store.changesAfter(0);
    expect(changes.map((c) => c.message.type)).toEqual(["worker.update", "job.upsert", "job.upsert", "message.append", "event.append"]);
    const source = store.sourceId;
    const cursor = changes.at(-1)!.cursor;
    store.close();
    store = Store.open(path);
    expect(store.sourceId).toBe(source);
    expect(store.savedClaudeLogin).toBe(false);
    store.preferSavedClaudeLogin();
    store.preferSavedClaudeLogin();
    store.close();
    store=Store.open(path);
    expect(store.savedClaudeLogin).toBe(true);
    expect(store.changesAfter(0)).toEqual(changes);
    expect(store.changesAfter(cursor)).toEqual([]);
    store.updateJob(job.id, { move: "complete" });
    const completedCursor = store.changesAfter(cursor).at(-1)!.cursor;
    expect(() => store.updateJob(job.id, { move: "ask" })).toThrow();
    expect(store.changesAfter(completedCursor)).toEqual([]);
  });
});
