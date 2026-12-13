import { describe, expect, it } from "vitest";
import { z } from "zod";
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
  Job as JobSchema,
  GithubPr,
  PUBLISH_FEATURE,
  emptyLoadout,
  isGithubPrUrl,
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

const skill = {
  name: "frontend-design",
  description: "Visual direction for new UI.",
  source: { repo: "anthropics/skills", path: "skills/frontend-design", commit: "7b0d3f1".padEnd(40, "0") },
  digest: "a".repeat(64),
  files: 3,
  bytes: 4096,
};
const loadout = { ...emptyLoadout, revision: 3, instructions: "Run the checks.", skills: [skill] };
const probe = { version: "2.1.104", model: { value: "Sonnet 4.6", from: "Claude Code default" }, effort: null, models: [] };
const status = {
  revision: 3,
  applied: 3,
  checkedAt: new Date("2026-12-03T12:00:00.000Z"),
  tools: { claude: probe, codex: { ...probe, version: "0.172.0" } },
  items: [{ item: "instructions" as const, tool: "codex" as const, state: "edited" as const, path: "~/.pitwall/loadout/codex/AGENTS.md", text: "edited" }],
};
const request = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const waiting = {
  state: "waiting" as const, id: request, at: new Date("2026-12-04T15:30:00.000Z"),
  url: "https://auth.openai.com/codex/device" as const, code: "J1Q7-EWUDN", expiresAt: new Date("2026-12-04T15:45:00.000Z"),
};

const daemonSamples: ByType<DaemonMessage> = {
  "loadout.request": { type: "loadout.request", seq: 1, request },
  "remote.result": { type: "remote.result", seq: 11, request, result: { ok: true, result: { jobs: [] } } },
  hello: { type: "hello", seq: 1, daemonId: DaemonId.parse("d-1"), version: "0.0.0", workers: [worker] },
  "worker.update": { type: "worker.update", seq: 2, worker },
  "job.upsert": { type: "job.upsert", seq: 3, job },
  "message.append": { type: "message.append", seq: 4, message },
  "event.append": { type: "event.append", seq: 5, event },
  "transcript.chunk": { type: "transcript.chunk", seq: 6, job: jobId, text: "hello" },
  "loadout.status": { type: "loadout.status", seq: 7, status },
  "loadout.resolved": { type: "loadout.resolved", seq: 8, request, result: { ok: true, skill } },
  "login.flow": { type: "login.flow", seq: 9, tool: "codex", flow: waiting },
  "publish.result": { type: "publish.result", seq: 13, request, job: jobId, result: { ok: true, pr: { url: "https://github.com/o/r/pull/7", number: 7 } } },
  "integration.update": { type: "integration.update", seq: 12, name: "github", login: "ok" },
  ack: { type: "ack", upTo: 10 },
};

const dashboardSamples: ByType<DashboardMessage> = {
  "tool.update": { type: "tool.update", seq: 42, command: { action: "update", tool: "codex", current: "0.172.0", latest: "0.177.4" } },
  "login.complete": { type: "login.complete", seq: 1, tool: "claude", flow: request, envelope: { request, publicKey: "A".repeat(87), iv: "A".repeat(16), ciphertext: "A".repeat(24) } },
  "loadout.snapshot": { type: "loadout.snapshot", seq: 1, request, loadout },
  "remote.request": { type: "remote.request", seq: 10, request, agent: "connector:test", command: { op: "status" } },
  "job.stop": { type: "job.stop", seq: 1, job: jobId },
  "transcript.open": { type: "transcript.open", seq: 2, job: jobId },
  "transcript.close": { type: "transcript.close", seq: 3, job: jobId },
  "loadout.apply": { type: "loadout.apply", seq: 4, loadout, restore: ["instructions"] },
  "loadout.resolve": { type: "loadout.resolve", seq: 5, request, url: "https://github.com/anthropics/skills/tree/main/skills/pdf" },
  "login.start": { type: "login.start", seq: 6, tool: "codex", flow: request },
  "login.cancel": { type: "login.cancel", seq: 7, tool: "codex", flow: request },
  "login.check": { type: "login.check", seq: 8, tool: "claude" },
  "job.publish": { type: "job.publish", seq: 1, job: jobId, request },
  ack: { type: "ack", upTo: 9 },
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

describe("GitHub sign-in on the wire", () => {
  const github = { ...waiting, url: "https://github.com/login/device" as const, code: "ABCD-1234" };

  it("accepts a GitHub device flow and its status", () => {
    expect(parseDaemonMessage(overWire({ type: "login.flow", seq: 1, tool: "github", flow: github })).ok).toBe(true);
    for (const login of ["ok", "missing", "not-installed"]) expect(parseDaemonMessage({ type: "integration.update", seq: 1, name: "github", login }).ok).toBe(true);
    for (const type of ["login.start", "login.cancel"]) expect(parseDashboardMessage({ type, seq: 1, tool: "github", flow: request }).ok).toBe(true);
    expect(parseDashboardMessage({ type: "login.check", seq: 1, tool: "github" }).ok).toBe(true);
  });

  it("ties each device page to its own tool", () => {
    expect(parseDaemonMessage(overWire({ type: "login.flow", seq: 1, tool: "github", flow: waiting })).ok).toBe(false);
    expect(parseDaemonMessage(overWire({ type: "login.flow", seq: 1, tool: "codex", flow: github })).ok).toBe(false);
    expect(parseDaemonMessage(overWire({ type: "login.flow", seq: 1, tool: "github", flow: { ...github, url: "https://github.com/login/device?x=1" } })).ok).toBe(false);
  });

  it("never carries an account name or an unknown status", () => {
    expect(parseDaemonMessage({ type: "integration.update", seq: 1, name: "github", login: "octocat" }).ok).toBe(false);
    expect(parseDaemonMessage({ type: "integration.update", seq: 1, name: "gitlab", login: "ok" }).ok).toBe(false);
    expect(parseDaemonMessage({ type: "integration.update", seq: 1, name: "github", login: "ok", account: "octocat" })).toEqual({
      ok: true, message: { type: "integration.update", seq: 1, name: "github", login: "ok" },
    });
  });

  it("keeps GitHub out of the worker tools and the Claude completion", () => {
    expect(parseDaemonMessage({ ...overWire(daemonSamples["worker.update"]) as object, worker: { ...worker, tool: "github" } }).ok).toBe(false);
    expect(parseDashboardMessage({ ...overWire(dashboardSamples["login.complete"]) as object, tool: "github" }).ok).toBe(false);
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

describe("a job's pull request", () => {
  const withPr = { ...job, pr: { url: "https://github.com/owner/repo/pull/42", number: 42 } };

  it("travels in job.upsert", () => {
    const sample = { type: "job.upsert", seq: 1, job: withPr };
    expect(parseDaemonMessage(overWire(sample))).toEqual({ ok: true, message: sample });
    expect(parseDaemonMessage(overWire({ ...sample, job: { ...withPr, pr: { url: withPr.pr.url } } })).ok).toBe(true);
  });

  it("is accepted and dropped by a reader that predates it", () => {
    const older = JobSchema.omit({ pr: true });
    expect(older.parse(overWire(withPr))).toEqual(job);
  });

  it("refuses a URL that is not HTTP or HTTPS", () => {
    const result = parseDaemonMessage({ type: "job.upsert", seq: 1, job: { ...withPr, pr: { url: "javascript:alert(1)" } } });
    expect(rejectedPaths(result)).toEqual(["job.pr.url"]);
  });
});

describe("publishing from the dashboard", () => {
  const hello = { ...daemonSamples.hello, features: [PUBLISH_FEATURE] };

  it("announces the publish feature in hello", () => {
    expect(parseDaemonMessage(overWire(hello))).toEqual({ ok: true, message: hello });
    expect(parseDaemonMessage(overWire({ ...hello, features: ["some-later-feature", PUBLISH_FEATURE] })).ok).toBe(true);
  });

  it("keeps hello readable by a dashboard that predates features", () => {
    // Older dashboards reject unknown capability values, so the feature must not go there.
    expect(parseDaemonMessage({ ...hello, capabilities: [PUBLISH_FEATURE] }).ok).toBe(false);
    // The hello schema as released in 0.2.1.
    const olderHello = z.object({ type: z.literal("hello"), seq: z.int().positive(), daemonId: DaemonId, version: z.string(), workers: z.array(z.unknown()),
      capabilities: z.array(z.enum(["claude-browser-login"])).max(1).optional() });
    const parsed = olderHello.safeParse(overWire(hello));
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("features");
  });

  it("carries a coded failure with a bounded message", () => {
    const failed = { type: "publish.result", seq: 1, request, job: jobId, result: { ok: false, error: { code: "gh_signed_out", message: "gh is not signed in." } } };
    expect(parseDaemonMessage(overWire(failed))).toEqual({ ok: true, message: failed });
    expect(parseDaemonMessage({ ...failed, result: { ok: false, error: { code: "Bad Code", message: "x" } } }).ok).toBe(false);
    expect(parseDaemonMessage({ ...failed, result: { ok: false, error: { code: "pr_failed", message: "x".repeat(1001) } } }).ok).toBe(false);
  });

  it("needs a request id and a job id", () => {
    expect(rejectedPaths(parseDashboardMessage({ type: "job.publish", seq: 1, job: jobId }))).toEqual(["request"]);
    expect(rejectedPaths(parseDashboardMessage({ type: "job.publish", seq: 1, request }))).toEqual(["job"]);
  });

  it.each([
    ["https://github.com/owner/repo/pull/42", true],
    ["https://github.com/owner/repo/pull/42/", true],
    ["http://github.com/owner/repo/pull/42", false],
    ["https://github.com.evil.test/owner/repo/pull/42", false],
    ["https://evil.test/github.com/owner/repo/pull/42", false],
    ["https://user:secret@github.com/owner/repo/pull/42", false],
    ["https://github.com:8443/owner/repo/pull/42", false],
    ["https://github.com/owner/repo/issues/42", false],
    ["javascript:alert(1)", false],
    ["not a url", false],
  ])("links only GitHub pull requests: %s", (url, ok) => {
    expect(isGithubPrUrl(url)).toBe(ok);
    expect(GithubPr.safeParse({ url, number: 42 }).success).toBe(ok);
  });
});
