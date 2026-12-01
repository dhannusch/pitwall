// Live check for the Claude driver: the five spike scenarios against the installed, logged-in
// `claude`, on its default model, each in a fresh git folder under $TMPDIR.
//
//   node scripts/claude-live.ts [simple,ask,steer,interrupt,resume]
//
// The script plays the daemon, which owns the driver, and the hiring agent, a local HTTP server
// that answers `ask`. It binds a local port and lets claude write its session files, so run it
// outside any sandbox. Exits 0 only when every check passes.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ClaudeDriver } from "../src/drivers/claude.ts";
import type { DriverEvent, McpServer } from "../src/drivers/driver.ts";

const MIN = 60_000;
const interruptBudgetMs = 500;
const self = fileURLToPath(import.meta.url);

// ---- The `ask` and `note` MCP server that each run gets. Runs when claude starts this file with --ask-server.

async function askServer() {
  const botUrl = process.env.BOT_URL ?? "";
  const tools = [
    {
      name: "ask",
      description: "Ask the agent that hired you a question and wait for its answer.",
      inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
    },
    {
      name: "note",
      description: "Send the agent that hired you a short progress note. Does not wait for a reply.",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  ];
  const post = async (path: string, body: object) => {
    const res = await fetch(botUrl + path, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(2 * MIN) });
    return (await res.json()) as { answer?: string };
  };
  const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const text = (t: string) => ({ content: [{ type: "text", text: t }] });
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === "initialize") {
      send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pitwall-live", version: "0" } } });
    } else if (method === "tools/list") {
      send({ id, result: { tools } });
    } else if (method === "tools/call" && params.name === "ask") {
      const { answer } = await post("/ask", { question: params.arguments.question }).catch(() => ({ answer: undefined }));
      send({ id, result: text(answer ?? "no answer yet, finish your turn") });
    } else if (method === "tools/call" && params.name === "note") {
      await post("/note", { text: params.arguments.text }).catch(() => {});
      send({ id, result: text("noted") });
    } else {
      send({ id, error: { code: -32601, message: `unknown method ${method}` } });
    }
  }
}

// ---- The hiring agent: records ask and note calls and answers ask through a scenario's handler.

type Ask = { at: number; question: string };

async function startBot() {
  const asks: Ask[] = [];
  let answer: (question: string) => Promise<string | undefined> = async () => undefined;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body || "{}");
    if (req.url === "/ask") asks.push({ at: performance.now(), question: parsed.question });
    const reply = req.url === "/ask" ? { answer: await answer(parsed.question) } : { ok: true };
    res.setHeader("content-type", "application/json").end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    asks,
    onAsk(handler: typeof answer) {
      answer = handler;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ---- The daemon's side: owns a driver and records what it reports.

type Seen = { t: number; event: DriverEvent };

function watch(driver: ClaudeDriver) {
  const seen: Seen[] = [];
  const waiters = new Set<{ match: (e: DriverEvent) => boolean; resolve: (s: Seen) => void }>();
  let ended = false;
  const done = (async () => {
    for await (const event of driver.events) {
      const s = { t: performance.now(), event };
      seen.push(s);
      console.log(`  ${event.type === "activity" ? event.kind.padEnd(8) + event.line : JSON.stringify(event).slice(0, 200)}`);
      for (const w of waiters) if (w.match(event)) w.resolve(s);
    }
    ended = true;
  })();
  return {
    seen,
    done,
    get ended() {
      return ended;
    },
    next(match: (e: DriverEvent) => boolean, timeoutMs: number, label: string): Promise<Seen> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`timed out waiting for ${label}`));
        }, timeoutMs);
        const waiter = {
          match,
          resolve: (s: Seen) => {
            clearTimeout(timer);
            waiters.delete(waiter);
            resolve(s);
          },
        };
        waiters.add(waiter);
      });
    },
  };
}

type Watch = ReturnType<typeof watch>;
type TurnEnd = Extract<DriverEvent, { type: "turn-end" }>;

const isTurnEnd = (e: DriverEvent): e is TurnEnd => e.type === "turn-end";
const isWaitTool = (e: DriverEvent) => e.type === "activity" && e.kind === "tool" && /wait\.js/.test(e.line);
const turnEnd = async (w: Watch, label: string) => (await w.next(isTurnEnd, 5 * MIN, label)).event as TurnEnd;

// A steer that lands after the last step can start a second turn. Wait until a turn end is followed by quiet.
async function settled(w: Watch): Promise<TurnEnd> {
  await turnEnd(w, "turn end");
  for (;;) {
    const before = w.seen.length;
    await sleep(5000);
    const last = w.seen.at(-1)?.event;
    if (!last || !isTurnEnd(last)) await turnEnd(w, "next turn end");
    else if (w.seen.length === before) return last;
  }
}

// ---- Scenarios

type Check = [name: string, pass: boolean, detail?: unknown];
type Run = {
  dir: string;
  bot: Awaited<ReturnType<typeof startBot>>;
  mcpServers: McpServer[];
  open(): { driver: ClaudeDriver; w: Watch };
  timings: Record<string, number>;
};

const read = (dir: string, file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trim() : undefined);
const kinds = (w: Watch) => new Set<string>(w.seen.map(({ event }) => (event.type === "activity" ? event.kind : event.type)));

const scenarios: Record<string, (run: Run) => Promise<Check[]>> = {
  async simple({ dir, mcpServers, open }) {
    const { driver, w } = open();
    await driver.start({
      dir,
      mcpServers,
      task: "Create hello.js that exports (CommonJS module.exports) a function hello() returning the string 'hello'. Create test.js that requires it and checks the result with node:assert. Run `node test.js`. Keep it brief.",
    });
    const end = await turnEnd(w, "completion");
    let testPasses = false;
    try {
      execFileSync("node", ["test.js"], { cwd: dir, stdio: "pipe" });
      testPasses = true;
    } catch {}
    return [
      ["turn completed", end.outcome === "completed", end.outcome],
      ["hello.js exists", read(dir, "hello.js") !== undefined],
      ["node test.js passes", testPasses],
      ["session id captured", driver.sessionId !== undefined, driver.sessionId],
      ["tool, file and usage activity seen", ["tool", "file", "usage"].every((k) => kinds(w).has(k)), [...kinds(w)].join(",")],
      ["limits event seen", kinds(w).has("limits"), JSON.stringify(w.seen.find(({ event }) => event.type === "limits")?.event)],
    ];
  },

  async ask({ dir, mcpServers, open, bot }) {
    bot.onAsk(async () => {
      await sleep(2000);
      return "Use YAML: create settings.yaml.";
    });
    const { driver, w } = open();
    await driver.start({
      dir,
      mcpServers,
      task: 'This repo needs a settings file holding {"theme": "dark"}. It can be settings.json or settings.yaml. Before choosing, call the `ask` tool with one question asking which format to use, then follow the answer exactly. Create only one file.',
    });
    const end = await turnEnd(w, "completion");
    const question = bot.asks[0]?.question;
    return [
      ["ask reached the agent", question !== undefined, question],
      ["question names the options", /json/i.test(question ?? "") && /yaml/i.test(question ?? "")],
      ["turn completed", end.outcome === "completed", end.outcome],
      ["settings.yaml created", read(dir, "settings.yaml") !== undefined],
      ["settings.json not created", read(dir, "settings.json") === undefined],
    ];
  },

  async steer({ dir, mcpServers, open, timings }) {
    const { driver, w } = open();
    await driver.start({
      dir,
      mcpServers,
      task: "Do these steps in order. 1) Run the shell command `node wait.js 20` in the foreground and wait for it. 2) Then create color.txt containing only the word blue. I may send you new instructions while you work; the newest instruction wins.",
    });
    await w.next(isWaitTool, 5 * MIN, "wait.js tool call");
    await sleep(2000);
    const steerAt = performance.now();
    await driver.send("Change of plan: color.txt must contain only the word green, not blue.");
    const end = await settled(w);
    timings.steerToSettledMs = Math.round(performance.now() - steerAt);
    const color = read(dir, "color.txt");
    return [
      ["turn completed", end.outcome === "completed", end.outcome],
      ["color.txt says green", color === "green", color],
    ];
  },

  async interrupt({ dir, mcpServers, open, timings }) {
    const { driver, w } = open();
    await driver.start({
      dir,
      mcpServers,
      task: "Run the shell command `node wait.js 60` in the foreground and wait for it, then create done.txt containing the word done.",
    });
    await w.next(isWaitTool, 5 * MIN, "wait.js tool call");
    await sleep(2000);
    const ending = w.next(isTurnEnd, 2 * MIN, "turn end after interrupt");
    const interruptAt = performance.now();
    await driver.interrupt();
    const end = await ending;
    const ms = end.t - interruptAt;
    timings.interruptToStopMs = Math.round(ms);
    await sleep(3000);
    return [
      ["turn canceled", (end.event as TurnEnd).outcome === "canceled", (end.event as TurnEnd).outcome],
      [`stopped within ${interruptBudgetMs} ms of interrupt`, ms <= interruptBudgetMs, `${ms.toFixed(1)} ms`],
      ["done.txt not created", read(dir, "done.txt") === undefined],
      ["process still running after the interrupt", !w.ended],
    ];
  },

  async resume({ dir, mcpServers, open, timings }) {
    const word = `pomegranate${Math.floor(1000 + Math.random() * 9000)}`;
    const first = open();
    await first.driver.start({ dir, mcpServers, task: `Create a.txt containing exactly the word ${word}. Nothing else.` });
    const firstEnd = await turnEnd(first.w, "first completion");
    const sessionId = first.driver.sessionId;
    await first.driver.close();
    await first.w.done;
    const second = open();
    const resumeAt = performance.now();
    await second.driver.start({
      dir,
      mcpServers,
      sessionId,
      task: "Create b.txt containing exactly the same word you wrote to a.txt. Do not read a.txt; use your memory of this conversation.",
    });
    const end = await turnEnd(second.w, "resumed completion");
    timings.resumedTurnMs = Math.round(performance.now() - resumeAt);
    const b = read(dir, "b.txt");
    return [
      ["first turn completed", firstEnd.outcome === "completed", firstEnd.outcome],
      ["first process ended on close", first.w.ended],
      ["resumed turn completed", end.outcome === "completed", end.outcome],
      ["b.txt has the word from memory", b === word, `${b} vs ${word}`],
      ["session id kept on resume", sessionId !== undefined && second.driver.sessionId === sessionId, `${sessionId} -> ${second.driver.sessionId}`],
    ];
  },
};

function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "pitwall-claude-live-"));
  writeFileSync(join(dir, "README.md"), "# Fixture\n\nA scratch repo for the Pitwall Claude driver live check.\n");
  // A long step that is not a bare `sleep`, which Claude Code moves to the background.
  writeFileSync(
    join(dir, "wait.js"),
    "const s = Number(process.argv[2] ?? 10); console.log(`waiting ${s}s`); setTimeout(() => console.log('waited'), s * 1000);\n",
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=live", "-c", "user.email=live@example.invalid", "commit", "-qm", "fixture");
  return dir;
}

async function runScenario(name: string, play: (run: Run) => Promise<Check[]>): Promise<boolean> {
  const dir = makeFixture();
  const bot = await startBot();
  const opened: { driver: ClaudeDriver; w: Watch }[] = [];
  const run: Run = {
    dir,
    bot,
    mcpServers: [
      { name: "ask", command: process.execPath, args: [self, "--ask-server"], env: { BOT_URL: bot.url } },
    ],
    open() {
      const driver = new ClaudeDriver();
      const handle = { driver, w: watch(driver) };
      opened.push(handle);
      return handle;
    },
    timings: {},
  };
  console.log(`\n== ${name}  dir=${dir}`);
  let checks: Check[];
  try {
    checks = await play(run);
  } catch (error) {
    checks = [["scenario ran", false, (error as Error).message]];
  }
  for (const { driver, w } of opened) {
    await driver.close();
    await w.done;
  }
  await bot.close();
  for (const [check, pass, detail] of checks) {
    console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${check}${detail === undefined ? "" : ` (${String(detail)})`}`);
  }
  console.log(`INFO ${name}: timings ${JSON.stringify(run.timings)}`);
  return checks.every(([, pass]) => pass);
}

async function main() {
  const { positionals } = parseArgs({ allowPositionals: true });
  const names = positionals[0]?.split(",") ?? Object.keys(scenarios);
  let ok = true;
  for (const name of names) {
    const play = scenarios[name];
    if (!play) throw new Error(`unknown scenario ${name}; one of ${Object.keys(scenarios).join(", ")}`);
    ok = (await runScenario(name, play)) && ok;
  }
  process.exit(ok ? 0 : 1);
}

if (process.argv.includes("--ask-server")) await askServer();
else await main();
