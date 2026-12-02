import { describe, expect, it } from "vitest";
import {
  AgentId,
  DaemonId,
  EventId,
  JobId,
  MessageId,
  WorkerId,
  type DaemonMessage,
  type DashboardMessage,
  type Event,
  type Job,
  type Message,
  type Parsed,
  type Worker,
  parseDaemonMessage,
  parseDashboardMessage,
  parseTranscriptFrame,
} from "./index.ts";

type ByType<U extends { type: string }> = { [T in U["type"]]: Extract<U, { type: T }> };

const jobId = JobId.parse("job-1");

const worker: Worker = {
  id: WorkerId.parse("claude-max"),
  tool: "claude",
  plan: "max",
  login: "ok",
  limits: [{ window: "5h", resetsAt: new Date("2026-11-30T20:00:00.000Z") }],
};

const job: Job = {
  id: jobId,
  requestedBy: AgentId.parse("grok"),
  worker: worker.id,
  task: "add a test",
  dir: "/repo",
  state: "working",
};

const message: Message = {
  id: MessageId.parse("msg-1"),
  job: jobId,
  from: { worker: jobId },
  kind: "question",
  body: "yaml or json?",
  at: new Date("2026-11-30T19:00:00.000Z"),
};

const event: Event = {
  id: EventId.parse("evt-1"),
  job: jobId,
  at: new Date("2026-11-30T19:00:01.000Z"),
  kind: "tool",
  line: "Bash node test.js",
};

const wireMessage = { ...message, at: message.at.toJSON() };
const wireEvent = { ...event, at: event.at.toJSON() };

const daemonSamples: ByType<DaemonMessage> = {
  hello: { type: "hello", seq: 1, daemonId: DaemonId.parse("d-1"), version: "0.0.0", workers: [worker] },
  "worker.update": { type: "worker.update", seq: 2, worker },
  "job.upsert": { type: "job.upsert", seq: 3, job },
  "message.append": { type: "message.append", seq: 4, message },
  "event.append": { type: "event.append", seq: 5, event },
  "transcript.chunk": { type: "transcript.chunk", seq: 6, job: jobId, text: "hello" },
  ack: { type: "ack", upTo: 9 },
};

const dashboardSamples: ByType<DashboardMessage> = {
  "job.stop": { type: "job.stop", seq: 1, job: jobId },
  "transcript.open": { type: "transcript.open", seq: 2, job: jobId },
  "transcript.close": { type: "transcript.close", seq: 3, job: jobId },
  "loadout.apply": { type: "loadout.apply", seq: 4, loadout: {} },
  ack: { type: "ack", upTo: 6 },
};

const overWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const rejectedPaths = (result: Parsed<unknown>) =>
  result.ok ? [] : result.issues.map((issue) => issue.path);

describe("parseDaemonMessage", () => {
  it.each(Object.values(daemonSamples))("accepts a $type sent over JSON", (sample) => {
    expect(parseDaemonMessage(overWire(sample))).toEqual({ ok: true, message: sample });
  });

  it("rejects a message with a wrong kind", () => {
    const result = parseDaemonMessage({ type: "message.append", seq: 1, message: { ...wireMessage, kind: "shout" } });
    expect(rejectedPaths(result)).toEqual(["message.kind"]);
  });

  it("rejects an event with a wrong kind", () => {
    const result = parseDaemonMessage({ type: "event.append", seq: 1, event: { ...wireEvent, kind: "log" } });
    expect(rejectedPaths(result)).toEqual(["event.kind"]);
  });

  it("rejects a job with a missing id", () => {
    const { id: _id, ...rest } = job;
    expect(rejectedPaths(parseDaemonMessage({ type: "job.upsert", seq: 1, job: rest }))).toEqual(["job.id"]);
  });

  it("rejects a message with a missing id", () => {
    const { id: _id, ...rest } = wireMessage;
    expect(rejectedPaths(parseDaemonMessage({ type: "message.append", seq: 1, message: rest }))).toEqual([
      "message.id",
    ]);
  });

  it("rejects an unknown job state", () => {
    const result = parseDaemonMessage({ type: "job.upsert", seq: 1, job: { ...job, state: "paused" } });
    expect(rejectedPaths(result)).toEqual(["job.state"]);
  });

  it("rejects a message with no seq", () => {
    expect(rejectedPaths(parseDaemonMessage({ type: "transcript.chunk", job: jobId, text: "x" }))).toEqual(["seq"]);
  });

  it("rejects a dashboard message", () => {
    expect(rejectedPaths(parseDaemonMessage(dashboardSamples["job.stop"]))).toEqual(["type"]);
  });
});

describe("parseDashboardMessage", () => {
  it.each(Object.values(dashboardSamples))("accepts a $type sent over JSON", (sample) => {
    expect(parseDashboardMessage(overWire(sample))).toEqual({ ok: true, message: sample });
  });

  it("rejects a stop with a missing job id", () => {
    expect(rejectedPaths(parseDashboardMessage({ type: "job.stop", seq: 1 }))).toEqual(["job"]);
  });

  it("rejects a daemon message", () => {
    expect(rejectedPaths(parseDashboardMessage(daemonSamples["job.upsert"]))).toEqual(["type"]);
  });

  it("rejects input that is not an object", () => {
    expect(parseDashboardMessage("job.stop").ok).toBe(false);
  });
});


it("bounds transient transcript frames separately from stored messages", () => {
  const frame = { type: "transcript.data", stream: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", job: "one", text: "hello", done: false };
  expect(parseTranscriptFrame(frame).ok).toBe(true);
  expect(parseDaemonMessage(frame).ok).toBe(false);
  expect(parseTranscriptFrame({ ...frame, text: "a".repeat(32769) }).ok).toBe(false);
  expect(parseTranscriptFrame({ ...frame, stream: "bad" }).ok).toBe(false);
});
