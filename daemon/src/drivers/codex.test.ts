import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexDriver, refusesLogin, threadParams } from "./codex.ts";
import type { DriverEvent, JobSetup } from "./driver.ts";

const fixtures = fileURLToPath(new URL("./codex-fixtures/", import.meta.url));
const fixture = (name: string) => join(fixtures, `${name}.jsonl`);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pitwall-codex-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function replay(path: string) {
  const driver = new CodexDriver({ command: [process.execPath, join(fixtures, "replay.ts"), path, dir] });
  const events = driver.events[Symbol.asyncIterator]();
  const until = async (match: (event: DriverEvent) => boolean) => {
    const seen: DriverEvent[] = [];
    for (;;) {
      const next = await events.next();
      if (next.done) throw new Error(`events ended; saw ${JSON.stringify(seen)}`);
      seen.push(next.value);
      if (match(next.value)) return seen;
    }
  };
  const ended = async () => (await events.next()).done === true;
  const rest = async () => {
    const seen: DriverEvent[] = [];
    for (let next = await events.next(); !next.done; next = await events.next()) seen.push(next.value);
    return seen;
  };
  const progress = vi.fn();
  const start = (task: string, sessionId?: string, setup?: JobSetup) => driver.start({ task, dir, sessionId, mcpServers: [], setup, progress });
  return { driver, until, ended, rest, start, progress };
}

function rewrite(name: string, edit: (lines: Record<string, unknown>[]) => unknown[]) {
  const lines = readFileSync(fixture(name), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const path = join(dir, `${name}-edited.jsonl`);
  writeFileSync(path, edit(lines).map((line) => JSON.stringify(line)).join("\n"));
  return path;
}

const turnEnd = (event: DriverEvent) => event.type === "turn-end";

/** The params of every request with this method that the driver sent to the replayed app-server. */
const sent = (method: string): Record<string, unknown>[] =>
  readFileSync(join(dir, "requests.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    .filter((request) => request.method === method)
    .map((request) => request.params ?? {});
const tool = (pattern: RegExp) => (event: DriverEvent) =>
  event.type === "activity" && event.kind === "tool" && pattern.test(event.line);
const lines = (seen: DriverEvent[]) => seen.flatMap((e) => (e.type === "activity" ? [`${e.kind} ${e.line}`] : []));
const limits = (seen: DriverEvent[]) => seen.flatMap((e) => (e.type === "limits" ? [e.limits] : []));

const fiveHour = (usedPercent: number) => ({ window: "5h", usedPercent, resetsAt: new Date(1796088804 * 1000) });
const week = (usedPercent: number) => ({ window: "week", usedPercent, resetsAt: new Date(1796566206 * 1000) });

describe("threadParams", () => {
  it("runs unattended in the workspace sandbox when the loadout sets nothing", () => {
    expect(threadParams("/w", [])).toEqual({ cwd: "/w", approvalPolicy: "never", sandbox: "workspace-write", config: { mcp_servers: {}, "sandbox_workspace_write.network_access": true } });
  });

  it("turns on the network only for the workspace sandbox", () => {
    const setup = (permissions: string) => ({ permissions, mcpServers: [] });
    expect(threadParams("/w", [], setup("workspace-write")).config).toMatchObject({ "sandbox_workspace_write.network_access": true });
    expect(threadParams("/w", [], setup("read-only")).config).not.toHaveProperty(["sandbox_workspace_write.network_access"]);
    expect(threadParams("/w", [], setup("danger-full-access")).config).not.toHaveProperty(["sandbox_workspace_write.network_access"]);
  });

  it("passes the loadout's model, effort, sandbox, instructions and servers", () => {
    const setup = { instructions: { file: "/j/AGENTS.md", text: "Run the checks." }, model: "gpt-6.1-sol", effort: "high", permissions: "read-only", mcpServers: [] };
    const params = threadParams("/w", [{ name: "playwright", command: "npx", args: ["@playwright/mcp"], env: {} }], setup);
    expect(params).toMatchObject({ model: "gpt-6.1-sol", sandbox: "read-only", developerInstructions: "Run the checks." });
    expect(params.config).toMatchObject({ model_reasoning_effort: "high", mcp_servers: { playwright: { command: "npx", default_tools_approval_mode: "approve" } } });
    expect(threadParams("/w", [], { ...setup, permissions: "anything else" }).sandbox).toBe("workspace-write");
  });

});

describe("CodexDriver on recorded app-server output", () => {
  it("adds the loadout's skills folder to this app-server before the thread starts", async () => {
    const run = replay(fixture("skills"));
    // The fixture answers skills/extraRoots/set before thread/start, so the run only completes if the driver sent it.
    await run.start("Create hello.js and test.js, then run node test.js.", undefined, { plugin: join(dir, "plugin"), mcpServers: [] });
    expect((await run.until(turnEnd)).at(-1)).toMatchObject({ type: "turn-end", outcome: "completed" });
    await run.driver.close();
  });

  it("turns a simple run into activity, both usage windows and a completed turn", async () => {
    const run = replay(fixture("simple"));
    await run.start("Create hello.js and test.js, then run node test.js.");
    const seen = await run.until(turnEnd);

    const tools = run.progress.mock.calls.flat();
    expect(tools.map((tool) => tool.running)).toEqual([true, false, true, false]);
    expect(tools[0].id).toBe(tools[1].id);
    expect(run.driver.sessionId).toBe("01a22e58-a9b4-7f23-a926-a62bff2837f2");
    expect(lines(seen)).toEqual([
      "message thread 01a22e58-a9b4-7f23-a926-a62bff2837f2 model=gpt-6.1-sol effort=low",
      "message I’ll create both files and run the test.\n",
      "tool $ /bin/zsh -lc 'pwd; rg --files -g AGENTS.md -g hello.js -g test.js'",
      "tool exit 1 $ /bin/zsh -lc 'pwd; rg --files -g AGENTS.md -g hello.js -g test.js'",
      "usage tokens total=22089 last=22089",
      "file add hello.js",
      "file add test.js",
      "tool $ /bin/zsh -lc 'node test.js'",
      "tool exit 0 $ /bin/zsh -lc 'node test.js'",
      "usage tokens total=44494 last=22405",
      "message Created `hello.js` and `test.js`. `node test.js` passed.",
      "usage tokens total=66979 last=22485",
    ]);
    expect(limits(seen)).toEqual([
      [fiveHour(0), week(5)],
      [fiveHour(1), week(5)],
    ]);
    expect(seen.at(-1)).toEqual({
      type: "turn-end",
      outcome: "completed",
      text: "Created `hello.js` and `test.js`. `node test.js` passed.",
    });

    await run.driver.close();
    expect(await run.ended()).toBe(true);
  });

  it("reports the ask tool call and its answer", async () => {
    const run = replay(fixture("ask"));
    await run.start("Ask which settings format to use.");
    const seen = await run.until(turnEnd);

    expect(lines(seen)).toEqual(
      expect.arrayContaining([
        'tool mcp ask.ask {"question":"Which format should I use: settings.json or settings.yaml?"}',
        'tool mcp ask.ask done [{"type":"text","text":"Use YAML: create settings.yaml."}]',
        "file add settings.yaml",
      ]),
    );
    expect(seen.at(-1)).toEqual({
      type: "turn-end",
      outcome: "completed",
      text: "Created `settings.yaml` as requested by the ask tool:\n\n```yaml\ntheme: dark\n```",
    });
    await run.driver.close();
  });

  it("steers the running turn instead of starting another", async () => {
    const run = replay(fixture("steer"));
    await run.start("Run node wait.js 20, then write blue to color.txt.");
    await run.until(tool(/^\$ .*node wait\.js 20/));
    await run.driver.send("Change of plan: green, not blue.");
    const seen = await run.until(turnEnd);

    expect(lines(seen)).toContain("tool exit 0 $ /bin/zsh -lc 'printf green > color.txt'");
    expect(seen.at(-1)).toEqual({
      type: "turn-end",
      outcome: "completed",
      text: "Command finished. Created `color.txt` containing only `green`.",
    });
    expect(limits(seen)).toEqual([[fiveHour(4), week(6)]]);
    await run.driver.close();
    expect(await run.ended()).toBe(true);
  });

  it("ends an interrupted turn as canceled and keeps the process", async () => {
    const run = replay(fixture("interrupt"));
    await run.start("Run node wait.js 60, then create done.txt.");
    await run.until(tool(/^\$ .*node wait\.js 60/));
    await run.driver.interrupt();
    const seen = await run.until(turnEnd);

    expect(seen.at(-1)).toEqual({
      type: "turn-end",
      outcome: "canceled",
      text: "I’ll run the command, wait for it to finish, then create `done.txt`.\n",
    });
    await run.driver.close();
    expect(await run.ended()).toBe(true);
  });

  it("resumes the same thread in a new process", async () => {
    const first = replay(fixture("resume-1"));
    await first.start("Create a.txt containing pomegranate1222.");
    expect((await first.until(turnEnd)).at(-1)).toMatchObject({ outcome: "completed" });
    const sessionId = first.driver.sessionId;
    await first.driver.close();
    expect(await first.ended()).toBe(true);

    const second = replay(fixture("resume-2"));
    await second.start("Create b.txt with the same word.", sessionId, { instructions: { file: "/jobs/j/instructions.md", text: "Commit on pitwall/job-1." }, mcpServers: [] });
    expect((await second.until(turnEnd)).at(-1)).toEqual({
      type: "turn-end",
      outcome: "completed",
      text: "Created `b.txt` containing exactly `pomegranate1222`, with no newline.",
    });
    expect(second.driver.sessionId).toBe("01a22e63-534d-7a71-81bb-70de0c8e2e93");
    expect(second.driver.sessionId).toBe(sessionId);
    expect(sent("thread/resume")).toEqual([expect.objectContaining({ threadId: sessionId, developerInstructions: "Commit on pitwall/job-1." })]);
    await second.driver.close();
  });
});

describe("CodexDriver on a refused login", () => {
  it.each([
    ["a made-up login the server refuses", "auth-failed", "Your access token could not be refreshed. Please log out and sign in again."],
    ["no login at all, after Codex's own retries", "not-logged-in", "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: a64be225fce7c2fd-IAH, request id: req_099c71666f17431b8c1033a945925193"],
  ])("marks the failed turn of %s", async (_, name, text) => {
    const run = replay(fixture(name));
    await run.start("say ok");
    const seen = await run.until(turnEnd);
    expect(seen.at(-1)).toEqual({ type: "turn-end", outcome: "failed", text, loginRefused: true });
    await run.driver.close();
  });

  it("does not mark a turn that failed for another reason", async () => {
    const path = rewrite("auth-failed", (lines) => lines.map((line) => JSON.parse(JSON.stringify(line).replaceAll('"codexErrorInfo":"unauthorized"', '"codexErrorInfo":"usageLimitExceeded"'))));
    const run = replay(path);
    await run.start("say ok");
    expect((await run.until(turnEnd)).at(-1)).toEqual({ type: "turn-end", outcome: "failed", text: expect.any(String) });
    await run.driver.close();
  });
});

describe("refusesLogin", () => {
  it("reads Codex's error codes for a refused login and nothing else", () => {
    expect(refusesLogin("unauthorized")).toBe(true);
    expect(refusesLogin({ httpConnectionFailed: { httpStatusCode: 401 } })).toBe(true);
    expect(refusesLogin({ responseStreamDisconnected: { httpStatusCode: 401 } })).toBe(true);
    expect(refusesLogin({ responseStreamDisconnected: { httpStatusCode: 503 } })).toBe(false);
    expect(refusesLogin({ httpConnectionFailed: { httpStatusCode: null } })).toBe(false);
    expect(refusesLogin("usageLimitExceeded")).toBe(false);
    expect(refusesLogin(null)).toBe(false);
    expect(refusesLogin(undefined)).toBe(false);
  });
});

describe("CodexDriver on edited recordings", () => {
  it("counts parent deltas and child thread work without protecting the agent or ending the parent turn", async () => {
    const path = rewrite("simple", (all) => {
      const start = all.find((line) => line.method === "turn/started")!;
      const { threadId, turn } = start.params as { threadId: string; turn: { id: string } };
      const parent = { threadId, turnId: turn.id };
      const wait = { type: "collabAgentToolCall", id: "wait", tool: "wait", receiverThreadIds: ["child"] };
      return [
        ...all.slice(0, all.indexOf(start) + 1),
        { method: "item/completed", params: { ...parent, item: { type: "userMessage", id: "steer" } } },
        { method: "item/started", params: { ...parent, item: { type: "collabAgentToolCall", id: "agent", tool: "spawnAgent" } } },
        { method: "item/agentMessage/delta", params: { ...parent, delta: "partial" } },
        { method: "item/started", params: { threadId: "child", item: { type: "commandExecution", id: "tool" } } },
        { method: "item/started", params: { ...parent, item: wait } },
        { method: "item/completed", params: { ...parent, item: { type: "subAgentActivity", agentThreadId: "other" } } },
        { method: "item/agentMessage/delta", params: { threadId: "child", delta: "child" } },
        { method: "item/completed", params: { ...parent, item: wait } },
        { method: "turn/completed", params: { threadId: "child", turn: { id: "child-turn", status: "failed" } } },
        all.find((line) => line.method === "turn/completed"),
        { exit: 0 },
      ];
    });
    const run = replay(path);
    await run.start("test");
    const seen = await run.rest();
    expect(run.progress.mock.calls).toEqual([
      [], [], [{ child: "child" }], [{ id: "wait", running: true, waitFor: ["child"] }],
      [{ child: "other" }], [{ child: "child" }], [{ id: "wait", running: false, waitFor: ["child"] }],
    ]);
    expect(seen.filter(turnEnd)).toMatchObject([{ outcome: "completed" }]);
    expect(seen.some(tool(/./))).toBe(false);
  });

  it("ignores a command exit that arrives after its turn completes", async () => {
    const path = rewrite("simple", (all) => {
      const index = all.findIndex((line) => line.method === "item/completed" && JSON.stringify(line).includes("commandExecution"));
      const [exit] = all.splice(index, 1);
      return [...all, exit, { exit: 0 }];
    });
    const run = replay(path);
    await run.start("Create hello.js and test.js, then run node test.js.");
    expect(await run.until(turnEnd)).toContainEqual(expect.objectContaining({ kind: "tool" }));
    expect((await run.rest()).some(tool(/exit/))).toBe(false);
  });

  it("keeps the last known window when a rate limit update leaves it out", async () => {
    let edited = false;
    const path = rewrite("simple", (all) =>
      all.map((line) => {
        if (edited || line.method !== "account/rateLimits/updated") return line;
        edited = true;
        const window = { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1796566206 };
        return { method: line.method, params: { rateLimits: { limitId: "codex", primary: null, secondary: window } } };
      }),
    );
    const run = replay(path);
    await run.start("Create hello.js and test.js, then run node test.js.");
    const seen = await run.until(turnEnd);

    expect(limits(seen)).toEqual([
      [fiveHour(0), week(5)],
      [fiveHour(0), week(7)],
      [fiveHour(1), week(5)],
    ]);
    await run.driver.close();
  });

  it("rejects start and stops app-server when the thread cannot resume", async () => {
    const path = rewrite("resume-2", (all) =>
      all.map((line) =>
        line.reply === "thread/resume" ? { reply: line.reply, error: { code: -32600, message: "no such thread" } } : line,
      ),
    );
    const run = replay(path);
    await expect(run.start("Create b.txt with the same word.", "01a22e63-0000-7000-8000-000000000000")).rejects.toThrow(
      "thread/resume: no such thread",
    );
    expect(await run.rest()).not.toContainEqual(expect.objectContaining({ type: "turn-end" }));
  });

  it("fails the turn and ends events when app-server dies mid-turn", async () => {
    const path = rewrite("simple", (all) => {
      const cut = all.findIndex((line) => line.method === "item/started" && JSON.stringify(line).includes("node test.js"));
      return [...all.slice(0, cut + 1), { exit: 3 }];
    });
    const run = replay(path);
    await run.start("Create hello.js and test.js, then run node test.js.");
    const seen = await run.until(turnEnd);

    expect(seen.at(-1)).toEqual({ type: "turn-end", outcome: "failed", text: "codex app-server exited (3)" });
    expect(await run.ended()).toBe(true);
    await expect(run.driver.send("still there?")).rejects.toThrow();
  });
});


describe("unresponsive app-server requests", () => {
  it.skipIf(process.platform === "win32")("kills a grandchild with no inherited pipes when the leader exits on EOF", async () => {
    const server = join(dir, "server.mjs");
    writeFileSync(server, `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
      writeFileSync("child.pid", String(child.pid));
      child.unref();
      await import(${JSON.stringify(join(fixtures, "replay.ts"))});
    `);
    const driver = new CodexDriver({ command: [process.execPath, server, fixture("simple"), dir] });
    await driver.start({ task: "test", dir, mcpServers: [] });
    const pid = Number(readFileSync(join(dir, "child.pid"), "utf8"));
    const alive = () => {
      // A zombie can remain until the host reaps it, but cannot run or write files.
      const ps = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
      if (ps.error) throw ps.error;
      return ps.status === 0 && !ps.stdout.trim().startsWith("Z");
    };
    try {
      expect(alive()).toBe(true);
      await driver.close();
      await vi.waitFor(() => expect(alive()).toBe(false));
    } finally {
      if (alive()) process.kill(pid, "SIGKILL");
    }
  });

  it("bounds startup when the installed process does not answer", async () => {
    const stalled = join(dir, "stalled.mjs");
    writeFileSync(stalled, "process.stdin.resume(); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n");
    const driver = new CodexDriver({ command: [process.execPath, stalled], requestTimeoutMs: 50, closeGraceMs: 50 });
    await expect(driver.start({ task: "hi", dir, mcpServers: [] })).rejects.toThrow("initialize timed out");
    await driver.close();
  });
});
