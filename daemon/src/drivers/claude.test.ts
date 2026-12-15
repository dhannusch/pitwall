import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { ClaudeDriver, claudeArgs, parseClaudeLine, refusesLogin } from "./claude.ts";
import type { DriverEvent } from "./driver.ts";

const at = new Date("2026-11-30T22:24:20.000Z");
const fixture = (name: string) => new URL(`./fixtures/claude-${name}.jsonl`, import.meta.url);
const parse = (name: string) =>
  readFileSync(fixture(name), "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => parseClaudeLine(JSON.parse(line), at));

const activity = (kind: string, line: string) => ({ type: "activity", at, kind, line });
const turnEnds = (events: DriverEvent[]) => events.filter((e) => e.type === "turn-end");
const lines = (events: DriverEvent[], kind: string) =>
  events.flatMap((e) => (e.type === "activity" && e.kind === kind ? [e.line] : []));

describe("parseClaudeLine on recorded spike runs", () => {
  it("maps a simple run to messages, tools, files, the 5h window and a completed turn", () => {
    const dir = "/tmp/pitwall-spike-work/claude-cli-simple-1796077454831";
    const answer =
      "Done. Created `hello.js` with the `hello()` function and `test.js` that imports and asserts it returns 'hello'. Test passed.";
    expect(parse("simple")).toEqual([
      activity("message", "init session=f5224107-4bb6-4463-920e-cc05b3774216 model=claude-haiku-4-5-20251001 mcp=ask:connected"),
      activity("tool", `Write ${dir}/hello.js`),
      activity("file", `${dir}/hello.js`),
      activity("tool", `Write ${dir}/test.js`),
      activity("file", `${dir}/test.js`),
      { type: "limits", limits: [{ window: "5h", status: "allowed", resetsAt: new Date("2026-12-01T00:10:00.000Z") }] },
      activity("tool", "Bash node test.js"),
      activity("message", answer),
      activity("usage", "turn success turns=4 in=26 out=592 cost_usd=0.07064250000000001"),
      { type: "turn-end", outcome: "completed", text: answer },
    ]);
  });

  it("shows an ask call with its question", () => {
    const events = parse("ask");
    expect(lines(events, "tool")).toContain(
      'mcp__ask__ask {"question":"Should I create the settings file as settings.json or settings.yaml?"}',
    );
    expect(turnEnds(events)).toEqual([
      { type: "turn-end", outcome: "completed", text: "Done! Created `settings.yaml` with `theme: dark`." },
    ]);
  });

  it("ends a steered run once, with the steer applied", () => {
    const events = parse("steer");
    expect(lines(events, "file")).toEqual(["/tmp/pitwall-spike-work/claude-cli-steer-1796077473181/color.txt"]);
    expect(turnEnds(events).map((e) => e.outcome)).toEqual(["completed"]);
  });

  it("ends an interrupted turn as canceled", () => {
    const events = parse("interrupt");
    expect(lines(events, "tool")).toEqual(['Bash node wait.js 60 && echo "done" > done.txt']);
    expect(turnEnds(events).map((e) => e.outcome)).toEqual(["canceled"]);
  });

  it("reports both turns of a resumed session", () => {
    const events = parse("resume");
    expect(lines(events, "message").filter((l) => l.startsWith("init"))).toEqual([
      expect.stringContaining("session=562fc162-be98-4ef7-bacd-c59401145730"),
      expect.stringContaining("session=562fc162-be98-4ef7-bacd-c59401145730"),
    ]);
    expect(turnEnds(events).map((e) => e.outcome)).toEqual(["completed", "completed"]);
  });

  it("fails a turn the CLI marks as an error, with the error as its text", () => {
    const [end] = turnEnds(parse("auth-failed"));
    expect(end).toEqual({
      type: "turn-end",
      outcome: "failed",
      text: expect.stringContaining("Failed to authenticate. API Error: 401"),
    });
  });
});

describe("refusesLogin", () => {
  const read = (name: string) => readFileSync(fixture(name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);

  it("finds the refused login in a revoked login's run and in a run with no login", () => {
    expect(read("auth-failed").map(refusesLogin)).toEqual([false, true, false]);
    expect(read("not-logged-in").map(refusesLogin)).toEqual([false, true, false]);
  });

  it("finds nothing in runs that reached a model", () => {
    for (const name of ["simple", "ask", "steer", "interrupt", "resume"]) expect(read(name).some(refusesLogin)).toBe(false);
  });
});

describe("parseClaudeLine on other lines", () => {
  it.each([
    ["five_hour", "5h", 0, 0],
    ["seven_day", "week", 0.875, 87.5],
    ["five_hour", "5h", 1, 100],
    ["seven_day", "week", 1.5, undefined],
    ["five_hour", "5h", "0.5", undefined],
  ])("reads utilization for %s (input %s)", (rateLimitType, window, utilization, usedPercent) => {
    const events = parseClaudeLine({ type: "rate_limit_event", rate_limit_info: {
      rateLimitType, utilization, status: "allowed", resetsAt: 1796083800,
    } }, at);
    expect(events).toEqual([{ type: "limits", limits: [{
      window, status: "allowed", resetsAt: new Date("2026-12-01T00:10:00.000Z"),
      ...(usedPercent === undefined ? {} : { usedPercent }),
    }] }]);
  });

  it("keeps known rate-limit status and drops unknown status without losing the reset", () => {
    for (const status of ["allowed_warning", "rejected", "future_status"]) {
      const events = parseClaudeLine({ type: "rate_limit_event", rate_limit_info: {
        status, resetsAt: 1796083800, rateLimitType: "five_hour",
      } }, at);
      expect(events).toEqual([{ type: "limits", limits: [{ window: "5h",
        resetsAt: new Date("2026-12-01T00:10:00.000Z"), ...(status === "future_status" ? {} : { status }) }] }]);
    }
  });
  const limit = (rateLimitType: string) =>
    parseClaudeLine({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1796083800, rateLimitType } }, at);

  it("maps the weekly window and skips windows a worker limit cannot name", () => {
    expect(limit("seven_day")).toEqual([
      { type: "limits", limits: [{ window: "week", status: "allowed", resetsAt: new Date("2026-12-01T00:10:00.000Z") }] },
    ]);
    expect(limit("seven_day_opus")).toEqual([]);
    expect(limit("overage")).toEqual([]);
  });

  it("maps nothing for lines without a rule or with an unexpected shape", () => {
    expect(parseClaudeLine(undefined, at)).toEqual([]);
    expect(parseClaudeLine({ type: "stream_event" }, at)).toEqual([]);
    expect(parseClaudeLine({ type: "system", subtype: "compact_boundary" }, at)).toEqual([]);
    expect(parseClaudeLine({ type: "assistant", message: { content: "not blocks" } }, at)).toEqual([]);
  });
});

describe("claudeArgs", () => {
  const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

  it("keeps user settings out and checks permissions when the loadout sets nothing", () => {
    const args = claudeArgs([], undefined);
    expect(args).toContain("--include-partial-messages");
    expect(flag(args, "--setting-sources")).toBe("project,local");
    expect(flag(args, "--permission-mode")).toBe("dontAsk");
    expect(flag(claudeArgs([], "resume", { mcpServers: [] }), "--permission-mode")).toBe("dontAsk");
    for (const name of ["--model", "--effort", "--plugin-dir", "--append-system-prompt-file", "--resume"]) expect(args).not.toContain(name);
  });

  it("honors a pinned bypass on resume", () => {
    const args = claudeArgs([], "resume", { mcpServers: [], permissions: "bypassPermissions" });
    expect(flag(args, "--permission-mode")).toBe("bypassPermissions");
  });

  it("passes the loadout's instructions, skills, model, effort and permissions", () => {
    const setup = {
      instructions: { file: "/jobs/j/loadout/CLAUDE.md", text: "Run the checks." },
      plugin: "/jobs/j/loadout/plugin",
      model: "opus",
      effort: "high",
      permissions: "dontAsk",
      mcpServers: [],
    };
    const args = claudeArgs([{ name: "playwright", command: "npx", args: ["@playwright/mcp"], env: {} }], "s-1", setup);
    expect(flag(args, "--append-system-prompt-file")).toBe("/jobs/j/loadout/CLAUDE.md");
    expect(flag(args, "--plugin-dir")).toBe("/jobs/j/loadout/plugin");
    expect(flag(args, "--model")).toBe("opus");
    expect(flag(args, "--effort")).toBe("high");
    expect(flag(args, "--permission-mode")).toBe("dontAsk");
    expect(flag(args, "--resume")).toBe("s-1");
    expect(JSON.parse(flag(args, "--mcp-config")!)).toEqual({ mcpServers: { playwright: { command: "npx", args: ["@playwright/mcp"], env: {} } } });
  });
});

describe("ClaudeDriver", () => {
  const bin = fileURLToPath(new URL("./fixtures/claude-fake.mjs", import.meta.url));
  const start = { dir: process.cwd(), mcpServers: [] };

  function drain(driver: ClaudeDriver) {
    const events: DriverEvent[] = [];
    const done = (async () => {
      for await (const event of driver.events) events.push(event);
    })();
    return { events, done };
  }

  it.each([true,false])("uses the selected credential source for a real child process (saved=%s)",async saved=>{
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN","test-environment-override");
    const driver=new ClaudeDriver({bin,savedLogin:()=>saved});
    const {events,done}=drain(driver);
    try {
      await driver.start({...start,task:"credential-source"});await driver.close();await done;
      expect(turnEnds(events)).toContainEqual(expect.objectContaining({type:"turn-end",text:saved?"saved":"environment"}));
    } finally {vi.unstubAllEnvs();await driver.close()}
  });

  it("counts partial blocks and subagent activity without recording chunks or protecting agents as tools", async () => {
    const driver = new ClaudeDriver({ bin });
    const { events, done } = drain(driver);
    const progress = vi.fn();
    await driver.start({ ...start, task: "partial", progress });
    await driver.close();
    await done;
    expect(progress.mock.calls).toEqual([
      [], [], [], [{ id: "agent", running: true, waitFor: ["agent"] }],
      [{ child: "agent" }], [{ child: "task" }], [{ child: "task" }],
      [], [{ id: "agent", running: false }],
    ]);
    expect(lines(events, "message")).toEqual(["child output"]);
    expect(events).toContainEqual(expect.objectContaining({ kind: "message", child: "agent" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "tool", child: "task" }));
    expect(lines(events, "tool")).toHaveLength(3);
  });

  it("captures the session and ends events with no failure when closed after a turn", async () => {
    const driver = new ClaudeDriver({ bin });
    const { events, done } = drain(driver);
    const progress = vi.fn();
    await driver.start({ ...start, task: "simple", progress });
    await driver.close();
    await done;
    const id = "toolu_014cymVNtSnFiDPWGa2THDZx";
    expect(progress).toHaveBeenCalledWith({ id, running: true });
    expect(progress).toHaveBeenCalledWith({ id, running: false });
    expect(driver.sessionId).toBe("f5224107-4bb6-4463-920e-cc05b3774216");
    expect(turnEnds(events).map((e) => e.outcome)).toEqual(["completed"]);
  });

  it("fails the turn when the process dies mid-turn", async () => {
    const driver = new ClaudeDriver({ bin });
    const { events, done } = drain(driver);
    await driver.start({ ...start, task: "crash" });
    await done;
    expect(driver.sessionId).toBe("crash-session");
    expect(turnEnds(events)).toEqual([
      { type: "turn-end", outcome: "failed", text: expect.stringMatching(/exit 3.*fake claude crashed/) },
    ]);
  });

  it.each([
    ["a revoked login", "auth-failed", /^Failed to authenticate\. API Error: 401/],
    ["no login", "not-logged-in", /^Not logged in · Please run \/login$/],
  ])("marks the turn of %s as a refused login", async (_, task, text) => {
    const driver = new ClaudeDriver({ bin });
    const { events, done } = drain(driver);
    await driver.start({ ...start, task });
    await driver.close();
    await done;
    expect(turnEnds(events)).toEqual([{ type: "turn-end", outcome: "failed", text: expect.stringMatching(text), loginRefused: true }]);
  });

  it("rejects start when the binary is missing", async () => {
    const driver = new ClaudeDriver({ bin: "/nonexistent/claude" });
    const { events, done } = drain(driver);
    await expect(driver.start({ ...start, task: "simple" })).rejects.toMatchObject({ code: "ENOENT" });
    await done;
    expect(events).toEqual([]);
  });
});
