import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCommand, type ArgsContext } from "./args.ts";

const ctx: ArgsContext = { cwd: "/work", env: {}, stdin: () => "task from stdin\n" };
const parse = (...argv: string[]) => parseCommand(argv, ctx);
const request = (...argv: string[]) => {
  const command = parse(...argv);
  if (command.kind !== "call") throw new Error(`expected a request, got ${command.kind}`);
  return command.request;
};

describe("run", () => {
  it("defaults to auto, detached, and the agent named by PITWALL_AGENT", () => {
    expect(parseCommand(["run", "fix the bug"], { ...ctx, env: { PITWALL_AGENT: "grok" } })).toEqual({
      kind: "call",
      request: { op: "run", task: "fix the bug", worker: "auto", dir: undefined, agent: "grok", wait: false },
    });
    expect(request("run", "x")).toMatchObject({ agent: "agent" });
  });

  it("resolves --dir against the working folder and expands ~", () => {
    expect(request("run", "x", "--dir", "repo/sub")).toMatchObject({ dir: "/work/repo/sub" });
    expect(request("run", "x", "--dir=~/code")).toMatchObject({ dir: join(homedir(), "code") });
  });

  it("takes the worker, --wait and --agent", () => {
    expect(request("run", "x", "--worker", "claude", "--wait", "--agent", "bot")).toMatchObject({ worker: "claude", wait: true, agent: "bot" });
  });

  it("joins an unquoted task and reads - from stdin", () => {
    expect(request("run", "fix", "the", "bug")).toMatchObject({ task: "fix the bug" });
    expect(request("run", "fix", "--title", "Fix the bug")).toMatchObject({ task: "fix", title: "Fix the bug" });
    expect(request("run", "fix")).not.toHaveProperty("title");
    expect(() => request("run", "fix", "--title", " ")).toThrow(/--title/);
    expect(() => request("run", "fix", "--title", "x".repeat(121))).toThrow(/--title/);
    expect(request("run", "-")).toMatchObject({ task: "task from stdin\n" });
  });
});

describe("reply, status, stop and usage", () => {
  it("builds each request", () => {
    expect(request("reply", "job-1", "use", "green", "--wait")).toEqual({ op: "reply", job: "job-1", text: "use green", agent: "agent", wait: true });
    expect(request("status")).toEqual({ op: "status", job: undefined });
    expect(request("status", "job-1")).toEqual({ op: "status", job: "job-1" });
    expect(request("stop", "job-1")).toEqual({ op: "stop", job: "job-1" });
    expect(request("usage")).toEqual({ op: "usage" });
  });
});

describe("help", () => {
  it("prints help for no arguments, --help, help <command> and <command> --help", () => {
    for (const argv of [[], ["--help"], ["help"], ["help", "run"], ["run", "--help"], ["stop", "-h"]]) {
      expect(parse(...argv).kind).toBe("help");
    }
    expect(parse("run", "--help")).toMatchObject({ text: expect.stringContaining("pitwall run <task>") });
  });

  it("runs the daemon for the daemon command", () => {
    expect(parse("daemon")).toEqual({ kind: "daemon" });
  });
});

describe("bad arguments", () => {
  const cases: [name: string, argv: string[]][] = [
    ["an unknown command", ["start", "x"]],
    ["an unknown flag", ["run", "x", "--model", "opus"]],
    ["a run without a task", ["run"]],
    ["--wait with --detach", ["run", "x", "--wait", "--detach"]],
    ["an unknown worker", ["run", "x", "--worker", "gemini"]],
    ["a reply without a message", ["reply", "job-1"]],
    ["a stop without a job", ["stop"]],
    ["a stop with two jobs", ["stop", "job-1", "job-2"]],
    ["usage with an argument", ["usage", "now"]],
  ];
  it.each(cases)("refuses %s with bad_args", (_, argv) => {
    expect(() => parse(...argv)).toThrow(expect.objectContaining({ code: "bad_args" }));
  });
});


describe("folder commands and timeout arguments", () => {
  it("resolves allow and disallow and attributes changes to the agent", () => {
    expect(request("allow", "repo", "--agent", "grok")).toEqual({ op: "allow", path: "/work/repo", agent: "grok" });
    expect(request("disallow", "~/code")).toEqual({ op: "disallow", path: join(homedir(), "code"), agent: "agent" });
    expect(request("roots")).toEqual({ op: "roots" });
  });
  it("accepts fractional seconds for run and reply waits", () => {
    expect(request("run", "x", "--wait", "--timeout", "0.5")).toMatchObject({ timeout: 0.5 });
    expect(request("reply", "job-1", "x", "--wait", "--timeout", "30")).toMatchObject({ timeout: 30 });
  });
  it.each([
    ["allow"], ["disallow", "a", "b"], ["roots", "a"],
    ...["0", "-1", "NaN", "Infinity", "2147484", ""].map((s) => ["run", "x", "--wait", "--timeout", s]),
    ["run", "x", "--timeout", "1"], ["reply", "job-1", "x", "--timeout", "1"],
  ])("rejects invalid arguments %j", (...argv) => {
    expect(() => request(...argv)).toThrow(expect.objectContaining({ code: "bad_args" }));
  });
});


describe("pair", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])("allows local HTTP on %s", (host) => {
    const dashboardUrl = `http://${host}:8787`;
    expect(parse("pair", dashboardUrl)).toEqual({ kind: "pair", dashboardUrl });
  });

  it.each(["http://public.example", "http://localhost.example", "http://127.0.0.2", "ws://public.example"])("rejects %s", (url) => {
    expect(() => parse("pair", url)).toThrow(/HTTPS/);
  });

  it("accepts an HTTPS dashboard URL", () => {
    expect(parse("pair", "https://pitwall.example/pair")).toEqual({ kind: "pair", dashboardUrl: "https://pitwall.example" });
    for (const args of [["pair"], ["pair", "file:///tmp/x"], ["pair", "https://user:secret@example.com"]]) {
      expect(() => parse(...args)).toThrow(expect.objectContaining({ code: "bad_args" }));
    }
  });
});


describe("bridge agent commands", () => {
  it("parses inbox cursors, threads, stable replies and handoffs", () => {
    expect(request("inbox", "--agent", "grok", "--after", "12")).toEqual({ op: "inbox", agent: "grok", after: 12 });
    expect(request("thread", "job-1")).toEqual({ op: "thread", job: "job-1" });
    expect(request("reply", "job-1", "yes", "--message-id", "answer-1")).toMatchObject({ messageId: "answer-1" });
    expect(request("run", "continue", "--parent", "job-1")).toMatchObject({ parent: "job-1" });
    expect(() => request("inbox", "--after", "-1")).toThrow(expect.objectContaining({ code: "bad_args" }));
  });
});

it("accepts safe setup origins and rejects credentials, paths and non-local HTTP", () => {
  expect(parse("init", "https://pitwall.example", "--worker", "codex")).toEqual({ kind: "init", dashboardUrl: "https://pitwall.example", worker: "codex" });
  expect(parse("init", "http://127.0.0.1:1234")).toMatchObject({ kind: "init" });
  for (const url of ["http://public.example", "https://user:secret@example.com", "https://example.com/auth/code", "https://example.com?token=example", "file:///tmp/pitwall"]) {
    expect(() => parse("init", url)).toThrow();
  }
});

describe("pr", () => {
  it("builds the request with only the flags given", () => {
    expect(request("pr", "job-1")).toEqual({ op: "pr", job: "job-1", draft: false });
    expect(request("pr", "job-1", "--title", "Fix it", "--body", "Why", "--base", "release/1.2", "--draft")).toEqual({
      op: "pr", job: "job-1", title: "Fix it", body: "Why", base: "release/1.2", draft: true,
    });
    expect(request("pr", "job-1", "--body", "-")).toMatchObject({ body: "task from stdin\n" });
    expect(parse("pr", "--help")).toMatchObject({ kind: "help", text: expect.stringContaining("pitwall pr <job>") });
  });

  it.each([
    [["pr"]], [["pr", "job-1", "job-2"]], [["pr", "job-1", "--title", " "]], [["pr", "job-1", "--base", "--upload-pack=x"]],
    [["pr", "job-1", "--base", "a b"]], [["pr", "job-1", "--force"]], [["pr", "job-1", "--title", "x".repeat(257)]],
  ])("refuses %j with bad_args", (argv) => {
    expect(() => parse(...argv)).toThrow(expect.objectContaining({ code: "bad_args" }));
  });
});

describe("prune", () => {
  it("defaults to a one-day dry run and accepts named jobs, age, force, confirmation and agent", () => {
    expect(request("prune")).toEqual({ op: "prune", jobs: [], olderThan: 1, yes: false, force: false, agent: "agent" });
    expect(request("prune", "job-a", "--older-than", "0", "job-b", "--yes", "--force", "--agent", "grok")).toEqual({
      op: "prune", jobs: ["job-a", "job-b"], olderThan: 0, yes: true, force: true, agent: "grok",
    });
  });

  it.each(["", "-1", "Infinity", "NaN"])("rejects invalid age %j", (age) => {
    expect(() => request("prune", `--older-than=${age}`)).toThrow(expect.objectContaining({ code: "bad_args" }));
  });

  it("shows prune in the overview and explains dry run in command help", () => {
    expect(parse("--help")).toMatchObject({ kind: "help", text: expect.stringContaining("pitwall prune") });
    expect(parse("prune", "--help")).toMatchObject({ kind: "help", text: expect.stringContaining("The default is a dry run.") });
  });
});

describe("daemon startup commands", () => {
  it("parses start and autostart actions", () => {
    expect(parse("start")).toEqual({ kind: "start" });
    expect(parse("autostart")).toEqual({ kind: "autostart", action: "status", shellHook: false });
    expect(parse("autostart", "install", "--shell-hook")).toEqual({ kind: "autostart", action: "install", shellHook: true });
    expect(parse("autostart", "remove")).toEqual({ kind: "autostart", action: "remove", shellHook: false });
  });

  it("rejects extra arguments and unknown actions", () => {
    for (const args of [["start", "now"], ["autostart", "enable"], ["autostart", "status", "remove"], ["autostart", "--bad"]]) {
      expect(() => parse(...args)).toThrow(expect.objectContaining({ code: "bad_args" }));
    }
  });
});
