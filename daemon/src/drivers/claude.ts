import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Event, WorkerLimit } from "@pitwall/protocol";
import type { Driver, DriverEvent, DriverStart, JobSetup, McpServer, TurnOutcome } from "./driver.ts";
import { workerEnv } from "./env.ts";

type Rule = (raw: unknown, at: Date) => DriverEvent[];
type Rules = Readonly<Record<string, Rule>>;

const rule =
  <S extends z.ZodType>(schema: S, map: (raw: z.output<S>, at: Date) => DriverEvent[]): Rule =>
  (raw, at) => {
    const parsed = schema.safeParse(raw);
    return parsed.success ? map(parsed.data, at) : [];
  };

const Head = z.object({ type: z.string(), subtype: z.string().optional() });

function dispatch(rules: Rules, raw: unknown, at: Date): DriverEvent[] {
  const head = Head.safeParse(raw);
  if (!head.success) return [];
  const { type, subtype } = head.data;
  const match = rules[`${type}:${subtype}`] ?? rules[type];
  return match ? match(raw, at) : [];
}

const oneLine = (value: unknown) =>
  (typeof value === "string" ? value : (JSON.stringify(value) ?? "")).replace(/\s+/g, " ").trim().slice(0, 160);

const activity = (at: Date, kind: Event["kind"], line: unknown): DriverEvent => ({
  type: "activity",
  at,
  kind,
  line: oneLine(line),
});

// The input field that says what a tool call does.
const toolSubject: Readonly<Record<string, string>> = {
  Bash: "command",
  Read: "file_path",
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
  Glob: "pattern",
  Grep: "pattern",
  WebFetch: "url",
  WebSearch: "query",
};
const fileWriters = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const blockRules: Rules = {
  text: rule(z.object({ text: z.string() }), ({ text }, at) => (text.trim() ? [activity(at, "message", text)] : [])),
  tool_use: rule(z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) }), ({ name, input }, at) => {
    const field = toolSubject[name];
    const subject = field === undefined ? input : input[field];
    const events = [activity(at, "tool", `${name} ${oneLine(subject)}`)];
    if (fileWriters.has(name)) events.push(activity(at, "file", subject));
    return events;
  }),
};

const windows: Readonly<Record<string, WorkerLimit["window"]>> = { five_hour: "5h", seven_day: "week" };
const canceledBy = new Set(["aborted_streaming", "aborted_tools"]);

const Result = z.object({
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  terminal_reason: z.string().optional(),
  num_turns: z.number().optional(),
  total_cost_usd: z.number().optional(),
  usage: z.object({ input_tokens: z.number().optional(), output_tokens: z.number().optional() }).optional(),
});

function outcomeOf({ subtype, is_error, terminal_reason }: z.output<typeof Result>): TurnOutcome {
  if (terminal_reason !== undefined && canceledBy.has(terminal_reason)) return "canceled";
  return subtype === "success" && !is_error ? "completed" : "failed";
}

const lineRules: Rules = {
  "system:init": rule(
    z.object({
      session_id: z.string(),
      model: z.string(),
      mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })),
    }),
    ({ session_id, model, mcp_servers }, at) => [
      activity(
        at,
        "message",
        `init session=${session_id} model=${model} mcp=${mcp_servers.map((s) => `${s.name}:${s.status}`).join(",")}`,
      ),
    ],
  ),
  assistant: rule(z.object({ message: z.object({ content: z.array(z.unknown()) }) }), ({ message }, at) =>
    message.content.flatMap((block) => dispatch(blockRules, block, at)),
  ),
  rate_limit_event: rule(
    z.object({ rate_limit_info: z.object({
      rateLimitType: z.string().optional(),
      resetsAt: z.number().optional(),
      status: z.enum(["allowed", "allowed_warning", "rejected"]).optional().catch(undefined),
      utilization: z.number().min(0).max(1).optional().catch(undefined),
    }) }),
    ({ rate_limit_info: { rateLimitType, resetsAt, status, utilization } }) => {
      const window = windows[rateLimitType ?? ""];
      if (window === undefined || resetsAt === undefined) return [];
      return [{ type: "limits", limits: [{
        window,
        resetsAt: new Date(resetsAt * 1000),
        ...(status ? { status } : {}),
        ...(utilization === undefined ? {} : { usedPercent: utilization * 100 }),
      }] }];
    },
  ),
  result: rule(Result, (result, at) => [
    activity(
      at,
      "usage",
      `turn ${result.subtype} turns=${result.num_turns} in=${result.usage?.input_tokens} out=${result.usage?.output_tokens} cost_usd=${result.total_cost_usd}`,
    ),
    { type: "turn-end", outcome: outcomeOf(result), text: result.result ?? result.errors?.join("\n") ?? "" },
  ]),
};

/** Maps one parsed line of `claude -p --output-format stream-json` output to driver events. */
export const parseClaudeLine = (raw: unknown, at: Date): DriverEvent[] => dispatch(lineRules, raw, at);

// With no login or a refused one, Claude Code answers with a synthetic assistant message that carries this error.
const RefusedLogin = z.object({ type: z.literal("assistant"), error: z.literal("authentication_failed") });

/** Claude Code refused its own login on this line, so the turn that ends next never reached a model. */
export const refusesLogin = (raw: unknown): boolean => RefusedLogin.safeParse(raw).success;

const ChildLine = z.object({ parent_tool_use_id: z.string().min(1) });
const ToolMessage = z.object({
  type: z.enum(["assistant", "user"]),
  message: z.object({ content: z.array(z.unknown()) }),
});
const ToolBlock = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("tool_use"), id: z.string(), name: z.string(),
    input: z.object({ run_in_background: z.boolean().optional() }).optional(),
  }),
  z.object({ type: z.literal("tool_result"), tool_use_id: z.string() }),
]);

const SessionLine = z.object({ session_id: z.string().min(1) });

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// A turn may wait on the `ask` tool for minutes while the hiring agent answers.
const mcpToolTimeoutMs = "600000";
const closeGraceMs = 5000;

/** The flags for one run. User settings stay out, so the loadout reaches the worker only through these. */
export function claudeArgs(mcpServers: readonly McpServer[], sessionId: string | undefined, setup?: JobSetup): string[] {
  const mcpConfig = {
    mcpServers: Object.fromEntries(mcpServers.map(({ name, command, args, env }) => [name, { command, args, env }])),
  };
  return [
    ...["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"],
    ...["--mcp-config", JSON.stringify(mcpConfig), "--strict-mcp-config"],
    ...["--setting-sources", "project,local"],
    ...["--permission-mode", setup?.permissions ?? "dontAsk"],
    // Nobody can answer the built-in question tool in print mode. Questions go through the `ask` MCP tool.
    ...["--disallowedTools", "AskUserQuestion"],
    ...(setup?.model ? ["--model", setup.model] : []),
    ...(setup?.effort ? ["--effort", setup.effort] : []),
    ...(setup?.plugin ? ["--plugin-dir", setup.plugin] : []),
    ...(setup?.instructions ? ["--append-system-prompt-file", setup.instructions.file] : []),
    ...(sessionId === undefined ? [] : ["--resume", sessionId]),
  ];
}

type Exit = { code: number | null; signal: NodeJS.Signals | null } | { error: Error };
type Run = { proc: ChildProcessWithoutNullStreams; exit: Promise<Exit> };

/** Drives the installed `claude` binary in print mode, with stream-json on stdin and stdout. */
export class ClaudeDriver implements Driver {
  readonly events: AsyncIterable<DriverEvent>;
  readonly #bin: string;
  readonly #savedLogin: () => boolean;
  #run: Run | undefined;
  #started: (run: Run) => void = () => {};
  #sessionId: string | undefined;
  #progress: DriverStart["progress"];
  #busy = false;
  #stderr = "";

  constructor({ bin = "claude", savedLogin = () => false }: { bin?: string; savedLogin?: () => boolean } = {}) {
    this.#bin = bin;
    this.#savedLogin = savedLogin;
    this.events = this.#read(new Promise((resolve) => (this.#started = resolve)));
  }

  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  async start({ task, dir, sessionId, mcpServers, setup, progress }: DriverStart): Promise<void> {
    if (this.#run) throw new Error("claude driver already started");
    this.#progress = progress;
    const proc = spawn(this.#bin, claudeArgs(mcpServers, sessionId, setup), {
      cwd: dir,
      detached: process.platform !== "win32",
      env: { ...workerEnv(process.env, this.#savedLogin() ? [] : ["CLAUDE_CODE_OAUTH_TOKEN"]), MCP_TOOL_TIMEOUT: mcpToolTimeoutMs },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exit = new Promise<Exit>((resolve) => {
      proc.once("exit", (code, signal) => resolve({ code, signal }));
      // A failed spawn emits "error" and no "exit".
      proc.once("error", (error) => resolve({ error }));
    });
    // A write after the process exited fails with EPIPE. The exit reaches the caller through `events`.
    proc.stdin.on("error", () => {});
    proc.stderr.setEncoding("utf8").on("data", (chunk: string) => (this.#stderr = (this.#stderr + chunk).slice(-2000)));
    this.#run = { proc, exit };
    this.#started(this.#run);
    await new Promise((resolve, reject) => proc.once("spawn", resolve).once("error", reject));
    await this.send(task);
  }

  async send(text: string): Promise<void> {
    this.#busy = true;
    await this.#write({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: this.#sessionId ?? "",
    });
  }

  async interrupt(): Promise<void> {
    await this.#write({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } });
  }

  async close(): Promise<void> {
    if (!this.#run) return;
    const { proc, exit } = this.#run;
    proc.stdin.end();
    const kill = (signal: NodeJS.Signals) => {
      if (process.platform === "win32" || proc.pid === undefined) return proc.kill(signal);
      try { process.kill(-proc.pid, signal); }
      catch { /* The group may have exited before the signal. */ }
    };
    // The leader can exit on EOF or SIGTERM while a tool still holds the pipes open.
    if (process.platform !== "win32" && proc.exitCode === null && proc.signalCode === null) {
      proc.once("exit", () => kill("SIGKILL"));
    }
    const term = setTimeout(() => kill("SIGTERM"), closeGraceMs);
    const force = setTimeout(() => kill("SIGKILL"), closeGraceMs * 2);
    await exit;
    clearTimeout(term);
    clearTimeout(force);
  }

  #write(message: object): Promise<void> {
    const run = this.#run;
    if (!run) return Promise.reject(new Error("claude driver not started"));
    return new Promise((resolve, reject) =>
      run.proc.stdin.write(`${JSON.stringify(message)}\n`, (error) => (error ? reject(error) : resolve())),
    );
  }

  async *#read(started: Promise<Run>): AsyncGenerator<DriverEvent> {
    const { proc, exit } = await started;
    let refused = false;
    for await (const line of createInterface({ input: proc.stdout, crlfDelay: Infinity })) {
      const raw = parseJson(line);
      const child = ChildLine.safeParse(raw).data?.parent_tool_use_id;
      if (child) {
        // Child tools, results and partial blocks belong to the child. Retain its
        // transcript without letting it change the parent session or finish its turn.
        if (ToolMessage.safeParse(raw).success || Head.safeParse(raw).data?.type === "stream_event") {
          this.#progress?.({ child });
        }
        for (const event of parseClaudeLine(raw, new Date())) {
          if (event.type === "activity") yield { ...event, child };
        }
        continue;
      }
      this.#sessionId = SessionLine.safeParse(raw).data?.session_id ?? this.#sessionId;
      // Partial chunks are liveness signals only. Full assistant blocks own the transcript.
      if (Head.safeParse(raw).data?.type === "stream_event") {
        this.#progress?.();
        continue;
      }
      const message = ToolMessage.safeParse(raw).data;
      if (message) {
        if (message.type === "assistant") this.#progress?.();
        for (const block of message.message.content) {
          const tool = ToolBlock.safeParse(block).data;
          if (tool?.type === "tool_use") {
            if (tool.name === "Task" || tool.name === "Agent") {
              if (!tool.input?.run_in_background) this.#progress?.({ id: tool.id, running: true, waitFor: [tool.id] });
            } else {
              this.#progress?.({ id: tool.id, running: true });
            }
          }
          if (tool?.type === "tool_result") this.#progress?.({ id: tool.tool_use_id, running: false });
        }
      }
      refused ||= refusesLogin(raw);
      for (const event of parseClaudeLine(raw, new Date())) {
        if (event.type !== "turn-end") {
          yield event;
          continue;
        }
        this.#busy = false;
        yield refused && event.outcome === "failed" ? { ...event, loginRefused: true } : event;
        refused = false;
      }
    }
    const ended = await exit;
    if (!this.#busy) return;
    this.#busy = false;
    const how = "error" in ended ? ended.error.message : `exit ${ended.code ?? ended.signal}`;
    yield { type: "turn-end", outcome: "failed", text: `claude ended mid-turn (${how}) ${this.#stderr.trim()}`.trim() };
  }
}
