import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CodexDriver } from "../src/drivers/codex.ts";
import type { DriverEvent, McpServer } from "../src/drivers/driver.ts";

const { values } = parseArgs({
  options: {
    mcp: { type: "boolean", default: false },
    scenarios: { type: "string", default: "simple,ask,steer,interrupt,resume" },
  },
});

const MIN = 60_000;
const INTERRUPT_BAR_MS = 500;
const self = fileURLToPath(import.meta.url);

function serveAskMcp() {
  const bot = process.env.BOT_URL ?? "";
  const job = process.env.JOB_ID ?? "";
  const tools = [
    {
      name: "ask",
      description: "Ask the agent that hired you a question and wait for its answer.",
      inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
    },
    {
      name: "note",
      description: "Send a short progress note to the agent that hired you.",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  ];
  const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "initialize") {
      const protocolVersion = params?.protocolVersion ?? "2025-06-18";
      send({ id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pitwall-live", version: "0" } } });
    } else if (method === "tools/list") {
      send({ id, result: { tools } });
    } else if (method === "tools/call") {
      const res = await fetch(`${bot}/${params.name}`, { method: "POST", body: JSON.stringify({ job, ...params.arguments }) });
      const { answer } = (await res.json()) as { answer?: string };
      send({ id, result: { content: [{ type: "text", text: answer ?? "noted" }] } });
    } else {
      send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  });
}

type BotEntry = { at: number; path: string; body: Record<string, unknown> };

async function startBot(answer: (question: string) => Promise<string>) {
  const log: BotEntry[] = [];
  const read = async (req: IncomingMessage) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    return JSON.parse(raw || "{}") as Record<string, unknown>;
  };
  const server = createServer(async (req, res) => {
    const body = await read(req);
    log.push({ at: performance.now(), path: req.url ?? "", body });
    const reply = req.url === "/ask" ? { answer: await answer(String(body.question)) } : { ok: true };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, log, close: () => new Promise((resolve) => server.close(resolve)) };
}

function makeRepo(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `pitwall-codex-live-${name}-`));
  writeFileSync(join(dir, "README.md"), "# Fixture\n\nA scratch repo for the Pitwall Codex driver check.\n");
  writeFileSync(
    join(dir, "wait.js"),
    "const s = Number(process.argv[2] ?? 10); console.log(`waiting ${s}s`); setTimeout(() => console.log('waited'), s * 1000);\n",
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=pitwall", "-c", "user.email=pitwall@example.invalid", "commit", "-qm", "fixture");
  return dir;
}

type Seen = { at: number; event: DriverEvent };

function watch(label: string, dir: string, mcpServers: McpServer[]) {
  const driver = new CodexDriver();
  const log: Seen[] = [];
  let cursor = 0;
  let ended = false;
  const finished = (async () => {
    for await (const event of driver.events) {
      log.push({ at: performance.now(), event });
      const text = event.type === "activity" ? `${event.kind.padEnd(7)} ${event.line}` : JSON.stringify(event);
      console.log(`  [${label}] ${text.replace(/\s+/g, " ").slice(0, 160)}`);
    }
    ended = true;
  })();
  return {
    driver,
    log,
    alive: () => !ended,
    endsWithin: (ms: number) => Promise.race([finished.then(() => true), sleep(ms).then(() => false)]),
    start: (task: string, sessionId?: string) => driver.start({ task, dir, sessionId, mcpServers }),
    async next(match: (event: DriverEvent) => boolean, timeoutMs: number, what: string): Promise<Seen> {
      const deadline = performance.now() + timeoutMs;
      for (;;) {
        while (cursor < log.length) {
          const seen = log[cursor++]!;
          if (match(seen.event)) return seen;
        }
        if (ended) throw new Error(`events ended before ${what}`);
        if (performance.now() > deadline) throw new Error(`timeout waiting for ${what}`);
        await sleep(20);
      }
    },
  };
}

type Run = ReturnType<typeof watch>;
type TurnEnd = Extract<DriverEvent, { type: "turn-end" }>;
type Check = [name: string, pass: boolean, detail?: unknown];
type Context = {
  dir: string;
  bot: Awaited<ReturnType<typeof startBot>>;
  open: () => Run;
  timings: Record<string, number>;
};

const isTurnEnd = (event: DriverEvent): event is TurnEnd => event.type === "turn-end";
const isTool = (pattern: RegExp) => (event: DriverEvent) =>
  event.type === "activity" && event.kind === "tool" && pattern.test(event.line);
const ofKind = (run: Run, kind: string) => run.log.some(({ event }) => event.type === "activity" && event.kind === kind);
const fileText = (dir: string, name: string) =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim() : undefined;

function limitsChecks(run: Run): Check[] {
  const last = run.log.flatMap(({ event }) => (event.type === "limits" ? [event.limits] : [])).at(-1) ?? [];
  const window = (name: string) => last.find((l) => l.window === name);
  const good = (name: string) => {
    const l = window(name);
    return l !== undefined && typeof l.usedPercent === "number" && l.resetsAt.getTime() > Date.now();
  };
  return [
    ["5h window has used percent and a future reset", good("5h"), JSON.stringify(window("5h"))],
    ["weekly window has used percent and a future reset", good("week"), JSON.stringify(window("week"))],
  ];
}

const scenarios: Record<string, { answer?: string; play: (ctx: Context) => Promise<Check[]> }> = {};

scenarios.simple = {
  async play(ctx) {
    const run = ctx.open();
    await run.start(
      "Create hello.js that exports (CommonJS module.exports) a function hello() returning the string 'hello'. Create test.js that requires it and checks the result with node:assert. Run `node test.js`. Keep it brief.",
    );
    const end = (await run.next(isTurnEnd, 5 * MIN, "turn end")).event as TurnEnd;
    let testPasses = false;
    try {
      execFileSync("node", ["test.js"], { cwd: ctx.dir, stdio: "pipe" });
      testPasses = true;
    } catch {}
    await run.driver.close();
    const endsAfterClose = await run.endsWithin(1000);
    return [
      ["turn completed", end.outcome === "completed", end.outcome],
      ["hello.js exists", fileText(ctx.dir, "hello.js") !== undefined],
      ["node test.js passes", testPasses],
      ["session id captured", run.driver.sessionId !== undefined, run.driver.sessionId],
      ["tool event seen", ofKind(run, "tool")],
      ["usage event seen", ofKind(run, "usage")],
      ...limitsChecks(run),
      ["events end after close", endsAfterClose],
    ];
  },
};

scenarios.ask = {
  answer: "Use YAML: create settings.yaml.",
  async play(ctx) {
    const run = ctx.open();
    const t0 = performance.now();
    await run.start(
      'This repo needs a settings file holding {"theme": "dark"}. It can be settings.json or settings.yaml. Before choosing, call the `ask` tool with one question asking which format to use, then follow the answer exactly. Create only one file.',
    );
    const end = (await run.next(isTurnEnd, 5 * MIN, "turn end")).event as TurnEnd;
    const ask = ctx.bot.log.find((e) => e.path === "/ask");
    if (ask) ctx.timings.startToAskMs = Math.round(ask.at - t0);
    await run.driver.close();
    return [
      ["ask reached the bot", ask !== undefined, ask?.body.question],
      ["question mentions the options", /json|yaml/i.test(String(ask?.body.question ?? ""))],
      ["turn completed", end.outcome === "completed", end.outcome],
      ["settings.yaml created", fileText(ctx.dir, "settings.yaml") !== undefined],
      ["settings.json not created", fileText(ctx.dir, "settings.json") === undefined],
    ];
  },
};

scenarios.steer = {
  async play(ctx) {
    const run = ctx.open();
    await run.start(
      "Do these steps in order. 1) Run the shell command `node wait.js 20` in the foreground and wait for it. 2) Then create color.txt containing only the word blue. I may send you new instructions while you work; the newest instruction wins.",
    );
    await run.next(isTool(/wait\.js/), 5 * MIN, "wait.js tool call");
    await sleep(2000);
    const steerAt = performance.now();
    await run.driver.send("Change of plan: color.txt must contain only the word green, not blue.");
    ctx.timings.steerAcceptedMs = Math.round(performance.now() - steerAt);
    let ends = 0;
    let end: TurnEnd;
    for (;;) {
      const seen = await run.next(isTurnEnd, 5 * MIN, "turn end");
      end = seen.event as TurnEnd;
      ends++;
      await sleep(5000);
      if (!run.log.slice(run.log.indexOf(seen) + 1).some(({ event }) => event.type === "activity")) break;
    }
    ctx.timings.steerToEndMs = Math.round(run.log.findLast(({ event }) => isTurnEnd(event))!.at - steerAt);
    await run.driver.close();
    return [
      ["turn completed", end.outcome === "completed", end.outcome],
      ["steer stayed in the same turn", ends === 1, `${ends} turn end(s)`],
      ["color.txt says green", fileText(ctx.dir, "color.txt") === "green", fileText(ctx.dir, "color.txt")],
    ];
  },
};

scenarios.interrupt = {
  async play(ctx) {
    const run = ctx.open();
    await run.start(
      "Run the shell command `node wait.js 60` in the foreground and wait for it, then create done.txt containing the word done.",
    );
    await run.next(isTool(/wait\.js/), 5 * MIN, "wait.js tool call");
    await sleep(2000);
    const interruptAt = performance.now();
    await run.driver.interrupt();
    ctx.timings.interruptAckMs = Math.round(performance.now() - interruptAt);
    const seen = await run.next(isTurnEnd, 2 * MIN, "turn end after interrupt");
    const ms = Math.round(seen.at - interruptAt);
    ctx.timings.interruptToEndMs = ms;
    await sleep(3000);
    const alive = run.alive();
    await run.driver.close();
    const end = seen.event as TurnEnd;
    return [
      ["turn canceled", end.outcome === "canceled", end.outcome],
      [`interrupt to stop under ${INTERRUPT_BAR_MS} ms`, ms < INTERRUPT_BAR_MS, `${ms} ms`],
      ["done.txt not created", fileText(ctx.dir, "done.txt") === undefined],
      ["process alive after interrupt", alive],
    ];
  },
};

scenarios.resume = {
  async play(ctx) {
    const word = `pomegranate${Math.floor(1000 + Math.random() * 9000)}`;
    const first = ctx.open();
    await first.start(`Create a.txt containing exactly the word ${word}. Nothing else.`);
    const firstEnd = (await first.next(isTurnEnd, 5 * MIN, "first turn end")).event as TurnEnd;
    const sessionId = first.driver.sessionId;
    await first.driver.close();
    const t1 = performance.now();
    const second = ctx.open();
    await second.start(
      "Create b.txt containing exactly the same word you wrote to a.txt. Do not read a.txt; use your memory of this conversation.",
      sessionId,
    );
    const end = (await second.next(isTurnEnd, 5 * MIN, "resumed turn end")).event as TurnEnd;
    ctx.timings.resumeTurnMs = Math.round(performance.now() - t1);
    await second.driver.close();
    return [
      ["first turn completed", firstEnd.outcome === "completed", firstEnd.outcome],
      ["resumed turn completed", end.outcome === "completed", end.outcome],
      ["b.txt has the word from memory", fileText(ctx.dir, "b.txt") === word, `${fileText(ctx.dir, "b.txt")} vs ${word}`],
      ["session id kept on resume", sessionId !== undefined && second.driver.sessionId === sessionId, sessionId],
    ];
  },
};

async function runScenario(name: string): Promise<boolean> {
  const scenario = scenarios[name];
  if (!scenario) throw new Error(`unknown scenario ${name}; one of ${Object.keys(scenarios).join(", ")}`);
  const dir = makeRepo(name);
  const job = `live-${name}-${Date.now()}`;
  const bot = await startBot(async () => {
    await sleep(2000);
    return scenario.answer ?? "no answer";
  });
  const mcpServers: McpServer[] = [
    { name: "ask", command: process.execPath, args: [self, "--mcp"], env: { BOT_URL: bot.url, JOB_ID: job } },
  ];
  const ctx: Context = { dir, bot, open: () => watch(name, dir, mcpServers), timings: {} };
  console.log(`\n== ${name}  dir=${dir}`);
  const t0 = performance.now();
  let checks: Check[];
  try {
    checks = [["scenario ran without error", true], ...(await scenario.play(ctx))];
  } catch (error) {
    checks = [["scenario ran without error", false, error instanceof Error ? error.message : error]];
  }
  ctx.timings.totalMs = Math.round(performance.now() - t0);
  await bot.close();
  for (const [check, pass, detail] of checks) {
    const suffix = detail === undefined ? "" : ` (${String(detail).slice(0, 200)})`;
    console.log(`${pass ? "PASS" : "FAIL"} codex/${name}: ${check}${suffix}`);
  }
  console.log(`INFO codex/${name}: timings ${JSON.stringify(ctx.timings)}`);
  return checks.every(([, pass]) => pass);
}

if (values.mcp) {
  serveAskMcp();
} else {
  let ok = true;
  for (const name of values.scenarios.split(",")) ok = (await runScenario(name)) && ok;
  process.exit(ok ? 0 : 1);
}
