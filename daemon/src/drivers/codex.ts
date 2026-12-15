import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { Event, WorkerLimit } from "@pitwall/protocol";
import type {
  ClientRequests,
  CodexErrorInfo,
  JsonRpcError,
  JsonRpcMessage,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
  RateLimitSnapshot,
  RequestId,
  SandboxMode,
  ServerNotifications,
  ServerRequestResults,
  ThreadItem,
  ThreadStartParams,
  Turn,
  TurnStatus,
  UserInput,
} from "./codex-protocol.ts";
import type { Driver, DriverEvent, DriverStart, JobSetup, McpServer, TurnOutcome } from "./driver.ts";
import { workerEnv } from "./env.ts";

export type CodexDriverOptions = { command?: readonly string[]; requestTimeoutMs?: number; closeGraceMs?: number };

type Activity = [kind: Event["kind"], line: string];
type ItemTable = { [T in ThreadItem["type"]]?: (item: Extract<ThreadItem, { type: T }>, dir: string) => Activity[] };
type Pending = { timer: NodeJS.Timeout; method: string; resolve: (result: unknown) => void; reject: (error: Error) => void };

const MCP_TOOL_TIMEOUT_SEC = 600;
const CLOSE_GRACE_MS = 5000;
const STDERR_TAIL_CHARS = 2000;

const outcomes: Record<TurnStatus, TurnOutcome> = {
  completed: "completed",
  interrupted: "canceled",
  failed: "failed",
  inProgress: "failed",
};

const windowsByMinutes: Partial<Record<number, WorkerLimit["window"]>> = { 300: "5h", 10080: "week" };

const declines = {
  "item/commandExecution/requestApproval": { decision: "decline" },
  "item/fileChange/requestApproval": { decision: "decline" },
  "mcpServer/elicitation/request": { action: "decline", content: null, _meta: null },
} satisfies ServerRequestResults;

const brief = (value: unknown) =>
  (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value))
    .replace(/\s+/g, " ")
    .slice(0, 300);

const itemStarted: ItemTable = {
  commandExecution: (item) => [["tool", `$ ${brief(item.command)}`]],
  mcpToolCall: (item) => [["tool", `mcp ${item.server}.${item.tool} ${brief(item.arguments)}`]],
};

const itemCompleted: ItemTable = {
  agentMessage: (item) => [["message", item.text]],
  commandExecution: (item) => [["tool", `exit ${item.exitCode} $ ${brief(item.command)}`]],
  fileChange: (item, dir) => item.changes.map((change) => ["file", `${change.kind.type} ${relative(dir, change.path)}`]),
  mcpToolCall: (item) => {
    const outcome = item.error ? `failed ${item.error.message}` : `done ${brief(item.result?.content)}`;
    return [["tool", `mcp ${item.server}.${item.tool} ${outcome}`]];
  },
};

/** Codex refused its login: a refused token reads "unauthorized", and no login at all fails with HTTP 401. */
export function refusesLogin(info: CodexErrorInfo | null | undefined): boolean {
  if (info === "unauthorized") return true;
  if (typeof info !== "object" || info === null) return false;
  return Object.values(info).some((variant) => (variant as { httpStatusCode?: unknown } | null)?.httpStatusCode === 401);
}

export function toLimits(snapshot: RateLimitSnapshot): WorkerLimit[] {
  return [snapshot.primary, snapshot.secondary].flatMap((w) => {
    const window = w?.windowDurationMins == null ? undefined : windowsByMinutes[w.windowDurationMins];
    if (!w || !window || w.resetsAt == null) return [];
    return [{ window, usedPercent: w.usedPercent, resetsAt: new Date(w.resetsAt * 1000) }];
  });
}


const mcpConfig = (servers: readonly McpServer[]) => ({
  mcp_servers: Object.fromEntries(
    servers.map((s) => [
      s.name,
      {
        command: s.command,
        args: [...s.args],
        env: { ...s.env },
        tool_timeout_sec: MCP_TOOL_TIMEOUT_SEC,
        default_tools_approval_mode: "approve",
      },
    ]),
  ),
});

const sandboxes: readonly SandboxMode[] = ["workspace-write", "read-only", "danger-full-access"];

/** `thread/start` and `thread/resume` parameters for one run, with the loadout's model, effort, sandbox and instructions. */
export function threadParams(dir: string, mcpServers: readonly McpServer[], setup?: JobSetup): ThreadStartParams {
  const sandbox = sandboxes.find((mode) => mode === setup?.permissions) ?? "workspace-write";
  return {
    cwd: dir,
    approvalPolicy: "never",
    sandbox,
    config: {
      ...mcpConfig(mcpServers),
      ...(setup?.effort ? { model_reasoning_effort: setup.effort } : {}),
      // Workers research, install packages and push, so the workspace sandbox gets the network. The dotted key
      // merges with the writable roots the daemon passes with -c. A nested sandbox_workspace_write table would replace them.
      ...(sandbox === "workspace-write" ? { "sandbox_workspace_write.network_access": true } : {}),
    },
    ...(setup?.model ? { model: setup.model } : {}),
    ...(setup?.instructions ? { developerInstructions: setup.instructions.text } : {}),
  };
}

export class CodexDriver implements Driver {
  readonly #command: readonly string[];
  readonly #requestTimeoutMs: number;
  readonly #closeGraceMs: number;
  readonly #out = new Readable({ objectMode: true, read() {} });
  readonly events: AsyncIterable<DriverEvent> = this.#out;
  readonly #pending = new Map<RequestId, Pending>();
  readonly #limits = new Map<WorkerLimit["window"], WorkerLimit>();
  #limitsKey = "";
  #proc: ChildProcessWithoutNullStreams | undefined;
  #exited: Promise<void> = Promise.resolve();
  #exit: Error | undefined;
  #closing = false;
  #stderr = "";
  #nextId = 1;
  #dir = "";
  #thread: string | undefined;
  #turn: { id: string; text: string } | undefined;
  #endedTurn: string | undefined;
  #progress: DriverStart["progress"];

  constructor({ command = ["codex"], requestTimeoutMs = 30000, closeGraceMs = CLOSE_GRACE_MS }: CodexDriverOptions = {}) {
    this.#command = command;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#closeGraceMs = closeGraceMs;
  }

  get sessionId(): string | undefined {
    return this.#thread;
  }

  async start({ task, dir, sessionId, mcpServers, setup, progress }: DriverStart): Promise<void> {
    this.#progress = progress;
    this.#dir = dir;
    const [bin = "codex", ...prefix] = this.#command;
    const proc = spawn(bin, [...prefix, "app-server"], { cwd: dir, env: workerEnv(process.env, []), stdio: "pipe", detached: process.platform !== "win32" });
    this.#proc = proc;
    // EOF can end the leader before either shutdown timer fires. A tool with
    // independent stdio would otherwise outlive even the process close event.
    if (process.platform !== "win32" && proc.pid !== undefined) {
      const group = -proc.pid;
      proc.once("exit", () => {
        try { process.kill(group, "SIGKILL"); }
        catch { /* The process group may already be empty. */ }
      });
    }
    this.#exited = new Promise((resolve) => {
      proc.on("error", (error) => resolve(this.#finish(`could not run codex: ${error.message}`)));
      proc.on("close", (code, signal) => resolve(this.#finish(`codex app-server exited (${code ?? signal})`)));
    });
    proc.stdin.on("error", () => {});
    proc.stderr.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });
    createInterface({ input: proc.stdout }).on("line", (line) => this.#onLine(line));

    try {
      await this.#request("initialize", {
        clientInfo: { name: "pitwall", title: "Pitwall", version: "0.0.0" },
        capabilities: { experimentalApi: false, requestAttestation: false },
      });
      this.#write({ method: "initialized" });
      this.#request("account/rateLimits/read", { excludeResetCreditDetails: true }).then(
        (read) => this.#takeLimits(read.rateLimits),
        (error: Error) => this.#activity("usage", `rate limits unavailable: ${error.message}`),
      );
      // Skills from the loadout, for this app-server process only. The owner's config is not touched.
      if (setup?.plugin) await this.#request("skills/extraRoots/set", { extraRoots: [join(setup.plugin, "skills")] });
      const params = threadParams(dir, mcpServers, setup);
      const thread =
        sessionId === undefined
          ? await this.#request("thread/start", params)
          : await this.#request("thread/resume", { ...params, threadId: sessionId, excludeTurns: true });
      this.#thread = thread.thread.id;
      this.#activity("message", `thread ${thread.thread.id} model=${thread.model} effort=${thread.reasoningEffort ?? "default"}`);
      await this.send(task);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async send(text: string): Promise<void> {
    const threadId = this.#thread;
    if (threadId === undefined) throw new Error("send before start");
    const input: UserInput[] = [{ type: "text", text, text_elements: [] }];
    const turn = this.#turn;
    if (turn) {
      try {
        await this.#request("turn/steer", { threadId, input, expectedTurnId: turn.id });
        return;
      } catch (error) {
        if (this.#turn?.id === turn.id) throw error;
      }
    }
    const started = await this.#request("turn/start", { threadId, input });
    this.#beginTurn(started.turn.id);
  }

  async interrupt(): Promise<void> {
    const threadId = this.#thread;
    const turn = this.#turn;
    if (threadId === undefined || !turn) return;
    try {
      await this.#request("turn/interrupt", { threadId, turnId: turn.id });
    } catch (error) {
      if (this.#turn?.id === turn.id) throw error;
    }
  }

  async close(): Promise<void> {
    const proc = this.#proc;
    if (!proc) return;
    this.#closing = true;
    proc.stdin.end();
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && proc.pid !== undefined) process.kill(-proc.pid, signal);
        else proc.kill(signal);
      } catch { /* The worker may have exited between the timer and the signal. */ }
    };
    const term = setTimeout(() => kill("SIGTERM"), this.#closeGraceMs);
    const force = setTimeout(() => kill("SIGKILL"), this.#closeGraceMs * 2);
    await this.#exited;
    clearTimeout(term);
    clearTimeout(force);
  }

  readonly #notifications: { [M in keyof ServerNotifications]: (params: ServerNotifications[M]) => void } = {
    "turn/started": (p) => this.#beginTurn(p.turn.id),
    "turn/completed": (p) => this.#endTurn(p.turn),
    "item/started": (p) => this.#item(itemStarted, p.item, p.turnId),
    "item/completed": (p) => {
      if (p.item.type === "agentMessage" && this.#turn?.id === p.turnId) this.#turn.text = p.item.text;
      this.#item(itemCompleted, p.item, p.turnId);
    },
    error: (p) => this.#activity("message", `error ${p.error.message}${p.willRetry ? " (retrying)" : ""}`),
    "thread/tokenUsage/updated": (p) =>
      this.#activity("usage", `tokens total=${p.tokenUsage.total.totalTokens} last=${p.tokenUsage.last.totalTokens}`),
    "account/rateLimits/updated": (p) => this.#takeLimits(p.rateLimits),
    "mcpServer/startupStatus/updated": (p) => {
      if (p.status === "failed") this.#activity("message", `mcp ${p.name} failed to start: ${p.error ?? "no reason given"}`);
    },
  };

  #onLine(line: string) {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    try {
      if (!("method" in message)) this.#onResponse(message);
      else if ("id" in message) this.#onServerRequest(message);
      else this.#onNotification(message);
    } catch (error) {
      this.#activity("message", `could not read a codex message: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  #onResponse(message: JsonRpcResponse | JsonRpcError) {
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(message.id);
    if ("error" in message) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
    else pending.resolve(message.result);
  }

  #onServerRequest({ id, method }: JsonRpcRequest) {
    const result = (declines as Partial<Record<string, unknown>>)[method];
    this.#activity("message", `codex asked for ${method}; declined, the worker runs unattended`);
    this.#write(
      result === undefined
        ? { id, error: { code: -32601, message: `pitwall does not handle ${method}` } }
        : { id, result },
    );
  }

  #onNotification({ method, params }: JsonRpcNotification) {
    const threadId = (params as { threadId?: unknown } | undefined)?.threadId;
    // This app-server serves one job. Child threads can show progress, but only
    // the parent thread can change tool protections, transcript or turn state.
    const child = typeof threadId === "string" && this.#thread !== undefined && threadId !== this.#thread;
    if (child) {
      if (method.startsWith("item/")) this.#progress?.({ child: threadId });
      return;
    }
    if (method.startsWith("item/") && /delta$/i.test(method)) this.#progress?.();
    const handle = this.#notifications[method as keyof ServerNotifications] as ((p: unknown) => void) | undefined;
    handle?.(params);
  }

  #beginTurn(id: string) {
    if (this.#turn?.id !== id && this.#endedTurn !== id) this.#turn = { id, text: "" };
  }

  #endTurn(turn: Turn) {
    const text = this.#turn?.id === turn.id ? this.#turn.text : "";
    this.#turn = undefined;
    this.#endedTurn = turn.id;
    this.#emit({
      type: "turn-end", outcome: outcomes[turn.status], text: text || turn.error?.message || "",
      ...(turn.status === "failed" && refusesLogin(turn.error?.codexErrorInfo) ? { loginRefused: true } : {}),
    });
  }

  #item(table: ItemTable, item: ThreadItem, turnId: string) {
    // A local echo of a steer says nothing about the model connection.
    if (this.#turn?.id !== turnId || item.type === "userMessage") return;
    if (item.type === "subAgentActivity") {
      if (typeof item.agentThreadId === "string") this.#progress?.({ child: item.agentThreadId });
      return;
    }
    if (item.type === "collabAgentToolCall" && item.tool === "wait") {
      const waitFor = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
      this.#progress?.({ id: item.id, running: table === itemStarted, waitFor });
    } else if (["commandExecution", "mcpToolCall", "dynamicToolCall", "sleep"].includes(item.type)) {
      this.#progress?.({ id: item.id, running: table === itemStarted });
    } else this.#progress?.();
    const describe = table[item.type] as ((item: ThreadItem, dir: string) => Activity[]) | undefined;
    for (const [kind, line] of describe?.(item, this.#dir) ?? []) this.#activity(kind, line);
  }

  #takeLimits(snapshot: RateLimitSnapshot) {
    for (const limit of toLimits(snapshot)) this.#limits.set(limit.window, limit);
    const limits = [...this.#limits.values()];
    const key = JSON.stringify(limits);
    if (key === this.#limitsKey) return;
    this.#limitsKey = key;
    this.#emit({ type: "limits", limits });
  }

  #activity(kind: Event["kind"], line: string) {
    this.#emit({ type: "activity", at: new Date(), kind, line });
  }

  #emit(event: DriverEvent) {
    if (!this.#exit) this.#out.push(event);
  }

  #request<M extends keyof ClientRequests>(
    method: M,
    params: ClientRequests[M]["params"],
  ): Promise<ClientRequests[M]["result"]> {
    if (this.#exit) return Promise.reject(this.#exit);
    const id = this.#nextId++;
    this.#write({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out after ${this.#requestTimeoutMs} ms`));
      }, this.#requestTimeoutMs).unref();
      this.#pending.set(id, { method, timer, resolve: resolve as (result: unknown) => void, reject });
    });
  }

  #write(message: JsonRpcMessage) {
    this.#proc?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #finish(reason: string) {
    if (this.#exit) return;
    const stderr = this.#stderr.replace(/\x1b\[[0-9;]*m/g, "").trim();
    const error = new Error(stderr ? `${reason}: ${stderr}` : reason);
    if (this.#turn) this.#emit({ type: "turn-end", outcome: this.#closing ? "canceled" : "failed", text: error.message });
    this.#turn = undefined;
    this.#exit = error;
    this.#out.push(null);
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.#pending.clear();
  }
}
