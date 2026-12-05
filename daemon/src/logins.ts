import { execFile, spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import {
  LoginFailure,
  UserCode,
  VerificationUrl,
  type DashboardMessage,
  type LoginFlow,
  type Tool,
  type Worker,
} from "@pitwall/protocol";
import { workerEnv } from "./drivers/env.ts";
import { tools, type TurnLogin } from "./jobs.ts";
import { converse } from "./loadout/probe.ts";
import type { Store } from "./store/store.ts";
import { ClaudeBrowserLogin } from "./claude-login.ts";

// ---- Login state: one table folds every piece of evidence into Worker.login

export type Login = Worker["login"];

/** What one piece of evidence says about a tool's login. DESIGN.md, "Login state", defines each. */
export type Reading = "valid" | "present" | "absent" | "rejected" | "unknown";

const after: Record<Login, Record<Reading, Login>> = {
  ok: { valid: "ok", present: "ok", absent: "missing", rejected: "expired", unknown: "ok" },
  // A refused login still looks present on the computer until it is replaced.
  expired: { valid: "ok", present: "expired", absent: "missing", rejected: "expired", unknown: "expired" },
  missing: { valid: "ok", present: "ok", absent: "missing", rejected: "expired", unknown: "missing" },
};

export const nextLogin = (login: Login, reading: Reading): Login => after[login][reading];

/**
 * Why a check runs, and so how its reading counts. `claimed` follows a sign-in someone vouches for: the
 * owner's "I signed in", or the tool's own login command ending well. `refused` follows a turn the tool refused.
 */
export type CheckReason = "plain" | "claimed" | "refused";
const counted: Record<CheckReason, (reading: Reading) => Reading> = {
  plain: (reading) => reading,
  claimed: (reading) => (reading === "present" ? "valid" : reading),
  refused: (reading) => (reading === "absent" ? "absent" : "rejected"),
};

// ---- Checks that run no model turn

export type Check = (tool: Tool, signal: AbortSignal) => Promise<Reading>;

const CHECK_TIMEOUT_MS = 20_000;
const exec = promisify(execFile);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Only `loggedIn` is read. The same answer names the account, which Pitwall never keeps.
const ClaudeStatus = z.object({ loggedIn: z.boolean() });

/** Claude Code's `auth status --json` answer. It reads the computer only, so a login is at most `present`. */
export function claudeReading(stdout: string | undefined): Reading {
  const status = ClaudeStatus.safeParse(parseJson(stdout ?? ""));
  return status.success ? (status.data.loggedIn ? "present" : "absent") : "unknown";
}

async function checkClaude(signal: AbortSignal, bin = "claude", saved = false): Promise<Reading> {
  const options = { cwd: homedir(), env: workerEnv(process.env, saved ? [] : ["CLAUDE_CODE_OAUTH_TOKEN"]), timeout: CHECK_TIMEOUT_MS, signal };
  try {
    return claudeReading((await exec(bin, ["auth", "status", "--json"], options)).stdout);
  } catch (error) {
    // Exit code 1 means signed out, and the answer is still on stdout.
    const stdout = (error as { stdout?: unknown }).stdout;
    return claudeReading(typeof stdout === "string" ? stdout : undefined);
  }
}

export type Answer<T> = { ok: true; value: T } | { ok: false; message: string } | undefined;

// What a refused login looks like in a Codex error, such as "401 Unauthorized" or "could not be refreshed".
const refusal = /\b401\b|unauthori[sz]ed|could not be refreshed|sign(?:ing)? in again/i;

// Only the account's type is read. The same answer names the account, which Pitwall never keeps.
const AccountResult = z.object({ account: z.object({ type: z.string() }).nullable() });

/**
 * Codex's answers to `account/read` and `account/rateLimits/read`. The second one asks the server, so a
 * ChatGPT login it accepts is `valid`. An API key login has no such check and stays `present`.
 */
export function codexReading(account: Answer<unknown>, limits: Answer<unknown>): Reading {
  if (account === undefined) return "unknown";
  if (!account.ok) return refusal.test(account.message) ? "rejected" : "unknown";
  const read = AccountResult.safeParse(account.value);
  if (!read.success) return "unknown";
  if (read.data.account === null) return "absent";
  if (read.data.account.type !== "chatgpt" || limits === undefined) return "present";
  if (limits.ok) return z.object({ rateLimits: z.object({}).passthrough() }).safeParse(limits.value).success ? "valid" : "present";
  return refusal.test(limits.message) ? "rejected" : "present";
}

const RpcAnswer = z.union([
  z.object({ id: z.number(), error: z.object({ message: z.string() }) }),
  z.object({ id: z.number(), result: z.unknown() }),
]);

async function checkCodex(signal: AbortSignal, bin = "codex"): Promise<Reading> {
  const answers = new Map<number, Answer<unknown>>();
  await converse(bin, ["app-server"], [
    { id: 1, method: "initialize", params: { clientInfo: { name: "pitwall", title: "Pitwall", version: "0.0.0" }, capabilities: { experimentalApi: false, requestAttestation: false } } },
    { method: "initialized" },
    { id: 2, method: "account/read", params: {} },
    { id: 3, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } },
  ], (line) => {
    const answer = RpcAnswer.safeParse(line).data;
    if (answer?.id === 2 || answer?.id === 3) answers.set(answer.id, "error" in answer ? { ok: false, message: answer.error.message } : { ok: true, value: answer.result });
    return answers.size === 2 ? true : undefined;
  }, signal);
  return codexReading(answers.get(2), answers.get(3));
}

export const checkTool: Check = (tool, signal) => (tool === "claude" ? checkClaude(signal) : checkCodex(signal));

// ---- Device sign-in: the tool's own login command, read for two strings only

export type DeviceLogin = { command: readonly [string, ...string[]]; lifetimeMs: number };

/** Tools with a sign-in that finishes away from the computer's keyboard. Claude Code 2.1.104 has none. */
export const deviceLogins: Partial<Record<Tool, DeviceLogin>> = {
  // Prints https://auth.openai.com/codex/device and a code that expires in 15 minutes, then waits.
  codex: { command: ["codex", "login", "--device-auth"], lifetimeMs: 15 * 60_000 },
};

export type DeviceCode = { url: VerificationUrl; code: UserCode };

const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g;
const CODE_WITHIN_MS = 30_000;
const MAX_OUTPUT = 16 * 1024;
const KILL_GRACE_MS = 2_000;

/** The verification URL and user code in a device sign-in's output. Only whole lines that match exactly count. */
export function readDeviceCode(output: string): DeviceCode | undefined {
  let url: VerificationUrl | undefined;
  let code: UserCode | undefined;
  for (const line of output.split(/\r\n|\r|\n/).slice(0, -1)) {
    const bare = line.replace(ESCAPES, "").trim();
    url ??= VerificationUrl.safeParse(bare).data;
    code ??= UserCode.safeParse(bare).data;
  }
  return url && code ? { url, code } : undefined;
}

export type DeviceResult = { ok: true } | { ok: false; reason: LoginFailure };
export type RunOptions = { signal: AbortSignal; onCode: (code: DeviceCode) => void; codeWithinMs?: number };
export type RunDeviceLogin = (method: DeviceLogin, options: RunOptions) => Promise<DeviceResult>;

function stopGroup(proc: ChildProcess): void {
  const send = (signal: NodeJS.Signals) => {
    try {
      if (process.platform !== "win32" && proc.pid !== undefined) process.kill(-proc.pid, signal);
      else proc.kill(signal);
    } catch { /* Already gone. */ }
  };
  send("SIGTERM");
  const force = setTimeout(() => send("SIGKILL"), KILL_GRACE_MS).unref();
  proc.once("close", () => clearTimeout(force));
}

/**
 * Runs the tool's own device sign-in in the tool's normal home. Its output is read only until the URL and
 * code turn up, and is never logged, stored or sent. Ok means the command ended well after showing a code.
 */
export const runDeviceLogin: RunDeviceLogin = (method, { signal, onCode, codeWithinMs = CODE_WITHIN_MS }) =>
  new Promise((resolve) => {
    const [bin, ...args] = method.command;
    const proc = spawn(bin, args, { cwd: homedir(), env: workerEnv(process.env, []), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let output = "";
    let shown = false;
    let ended: DeviceResult | undefined;
    let lifetime: NodeJS.Timeout | undefined;
    const stop = (result: DeviceResult) => {
      if (ended) return;
      ended = result;
      stopGroup(proc);
    };
    const read = (chunk: Buffer) => {
      if (shown || ended) return;
      output = (output + chunk.toString("utf8")).slice(0, MAX_OUTPUT);
      const found = readDeviceCode(output);
      if (found) {
        shown = true;
        output = "";
        clearTimeout(waitForCode);
        lifetime = setTimeout(() => stop({ ok: false, reason: "expired" }), method.lifetimeMs);
        onCode(found);
      } else if (output.length >= MAX_OUTPUT) stop({ ok: false, reason: "unreadable" });
    };
    // Both pipes keep draining after the code is found, so the tool never blocks on a full pipe.
    proc.stdout.on("data", read);
    proc.stderr.on("data", read);
    const waitForCode = setTimeout(() => stop({ ok: false, reason: "unreadable" }), codeWithinMs);
    const abort = () => stop({ ok: false, reason: LoginFailure.safeParse(signal.reason).data ?? "canceled" });
    signal.addEventListener("abort", abort, { once: true });
    const finish = (result: DeviceResult) => {
      clearTimeout(waitForCode);
      clearTimeout(lifetime);
      signal.removeEventListener("abort", abort);
      resolve(ended ?? result);
    };
    proc.once("error", () => finish({ ok: false, reason: "tool-error" }));
    proc.once("close", (code) => finish(code !== 0 ? { ok: false, reason: "tool-error" } : shown ? { ok: true } : { ok: false, reason: "unreadable" }));
    if (signal.aborted) abort();
  });

// ---- The service: checks, turn evidence and device sign-ins, per tool

type Flow = { id: string; tool: Tool; abort: AbortController; state: LoginFlow };

export type LoginsOptions = {
  store: Store;
  log?: (line: string) => void;
  check?: Check;
  devices?: Partial<Record<Tool, DeviceLogin>>;
  run?: RunDeviceLogin;
  now?: () => Date;
  checkMs?: number;
  claude?: ConstructorParameters<typeof ClaudeBrowserLogin>[0]["command"] | false;
};

const CHECK_EVERY_MS = 5 * 60_000;
const CLOSE_GRACE_MS = 3_000;

/**
 * Keeps each worker's login current and runs device sign-ins for the owner. The newest evidence wins: a
 * check whose tool got newer evidence while it ran is dropped. One sign-in per tool runs at a time.
 */
export class Logins {
  readonly #store: Store;
  readonly #log: (line: string) => void;
  readonly #check: Check;
  readonly #devices: Partial<Record<Tool, DeviceLogin>>;
  readonly #run: RunDeviceLogin;
  readonly #now: () => Date;
  readonly #checkMs: number;
  readonly #stop = new AbortController();
  readonly #generation: Record<Tool, number> = { claude: 0, codex: 0 };
  readonly #flows = new Map<Tool, Flow>();
  // Each tool's sign-ins run one after another, so a canceled one has exited before the next starts.
  readonly #queue: Record<Tool, Promise<void>> = { claude: Promise.resolve(), codex: Promise.resolve() };
  #timer: NodeJS.Timeout | undefined;
  readonly #claude?: ClaudeBrowserLogin;

  constructor({ store, log = () => {}, check, devices = deviceLogins, run = runDeviceLogin, now = () => new Date(), checkMs = CHECK_EVERY_MS, claude }: LoginsOptions) {
    this.#store = store;
    this.#log = log;
    this.#check = check ?? ((tool, signal) => tool === "claude" ? checkClaude(signal, "claude", store.savedClaudeLogin) : checkTool(tool, signal));
    this.#devices = devices;
    this.#run = run;
    this.#now = now;
    this.#checkMs = checkMs;
    if (claude !== false) this.#claude = new ClaudeBrowserLogin({
      command: claude,
      publish: flow => this.#publish("claude", flow),
      confirmed: async () => { store.preferSavedClaudeLogin(); return await this.check("claude", "claimed") === "valid"; },
    });
  }

  /** Checks every tool now and every few minutes. Run after the workers are registered. */
  start(): void {
    const all = () => { for (const tool of tools) void this.check(tool); };
    all();
    this.#timer = setInterval(all, this.#checkMs).unref();
  }

  /** Handles the owner's sign-in requests from the dashboard. Returns false for any other message. */
  handle(message: DashboardMessage): boolean {
    if (this.#claude?.handle(message)) return true;
    switch (message.type) {
      case "login.start":
        this.#start(message.tool, message.flow);
        return true;
      case "login.cancel":
        this.#end(message.tool, message.flow, "canceled");
        return true;
      case "login.check":
        void this.check(message.tool, "claimed");
        return true;
      default:
        return false;
    }
  }

  /** What a finished turn showed. A refused login is checked at once, to tell an expired login from a missing one. */
  report(tool: Tool, reading: TurnLogin): void {
    if (reading === "rejected") {
      void this.check(tool, "refused");
      return;
    }
    this.#generation[tool]++;
    this.#apply(tool, reading);
  }

  /** Checks the tool's login without a model turn and applies what it found, unless newer evidence arrived meanwhile. */
  async check(tool: Tool, reason: CheckReason = "plain"): Promise<Reading> {
    const generation = ++this.#generation[tool];
    const found = await this.#check(tool, this.#stop.signal).catch((): Reading => "unknown");
    const reading = counted[reason](found);
    if (generation === this.#generation[tool] && !this.#stop.signal.aborted) this.#apply(tool, reading);
    return reading;
  }

  /** Stops checks and ends any sign-in as interrupted. */
  async close(): Promise<void> {
    clearInterval(this.#timer);
    for (const flow of [...this.#flows.values()]) this.#end(flow.tool, flow.id, "interrupted");
    this.#stop.abort();
    await this.#claude?.close();
    await Promise.race([Promise.all(Object.values(this.#queue)), sleep(CLOSE_GRACE_MS)]);
  }

  #apply(tool: Tool, reading: Reading): void {
    const worker = this.#store.listWorkers().find((w) => w.tool === tool);
    if (!worker) return;
    const login = nextLogin(worker.login, reading);
    if (login === worker.login) return;
    this.#store.upsertWorker({ ...worker, login });
    this.#log(`login: ${tool} is ${login}`);
  }

  #publish(tool: Tool, flow: LoginFlow): void {
    this.#store.publish({ type: "login.flow", tool, flow });
  }

  #start(tool: Tool, id: string): void {
    const method = this.#devices[tool];
    if (!method) return this.#publish(tool, { state: "failed", id, at: this.#now(), reason: "unsupported" });
    const running = this.#flows.get(tool);
    // A second request shows the sign-in already running, so two pages show the same code.
    if (running) return this.#publish(tool, running.state);
    const flow: Flow = { id, tool, abort: new AbortController(), state: { state: "starting", id, at: this.#now() } };
    this.#flows.set(tool, flow);
    this.#publish(tool, flow.state);
    this.#queue[tool] = this.#queue[tool].then(() => this.#runFlow(flow, method)).catch(() => {
      // Never log a runner's raw exception: it may include tool output.
      if (this.#flows.get(tool) === flow) {
        this.#flows.delete(tool);
        flow.abort.abort();
        this.#publish(tool, { state: "failed", id, at: this.#now(), reason: "tool-error" });
      }
      this.#log(`login: ${tool} sign-in failed`);
    });
  }

  async #runFlow(flow: Flow, method: DeviceLogin): Promise<void> {
    if (flow.abort.signal.aborted) return;
    const result = await this.#run(method, {
      signal: flow.abort.signal,
      onCode: ({ url, code }) => this.#step(flow, { state: "waiting", id: flow.id, at: this.#now(), url, code, expiresAt: new Date(this.#now().getTime() + method.lifetimeMs) }),
    });
    if (this.#flows.get(flow.tool) !== flow) return;
    // The tool stored a new login. The check confirms it before the owner hears it worked.
    const reading = result.ok ? await this.check(flow.tool, "claimed") : undefined;
    if (this.#flows.get(flow.tool) !== flow) return;
    this.#flows.delete(flow.tool);
    const at = this.#now();
    this.#publish(flow.tool, !result.ok ? { state: "failed", id: flow.id, at, reason: result.reason }
      : reading === "valid" ? { state: "succeeded", id: flow.id, at } : { state: "failed", id: flow.id, at, reason: "tool-error" });
  }

  #step(flow: Flow, state: LoginFlow): void {
    if (this.#flows.get(flow.tool) !== flow) return;
    flow.state = state;
    this.#publish(flow.tool, state);
  }

  #end(tool: Tool, id: string, reason: "canceled" | "interrupted"): void {
    const flow = this.#flows.get(tool);
    if (flow?.id !== id) return;
    this.#flows.delete(tool);
    flow.abort.abort(reason);
    this.#publish(tool, { state: "failed", id, at: this.#now(), reason });
  }
}
