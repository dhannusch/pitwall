import { RemoteCommands } from "./remote.ts";
import { remoteJobs, type CommandHandler } from "./stream.ts";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { loadConfig, type Paths } from "./config.ts";
import { jobView, pruneView, usageView } from "./cli/views.ts";
import { PitwallError, Request, type RequestOf, type Response } from "./cli/wire.ts";
import { ClaudeDriver } from "./drivers/claude.ts";
import { CodexDriver } from "./drivers/codex.ts";
import type { Driver } from "./drivers/driver.ts";
import { Jobs, type DriverFactory, type Tool } from "./jobs.ts";
import { createLog, logProcessErrors } from "./log.ts";
import { pairedDashboard, startLink, type Link } from "./link/index.ts";
import { defaultRoots, startTailer } from "./tailer/tailer.ts";
import { Bridge, messageView } from "./bridge/bridge.ts";
import { LoadoutService } from "./loadout/service.ts";
import { Logins } from "./logins.ts";
import { publishJob } from "./publish.ts";
import { PublishCommands } from "./publish-commands.ts";
import { Roots } from "./roots.ts";
import { ToolUpdateService } from "./tool-updates/service.ts";
import { type ConnectorCaller, Store } from "./store/store.ts";
import { Titles, cliGenerate } from "./titles.ts";

const driverFor: Record<Tool, (sandbox: { writableRoots: readonly string[] }) => Driver> = {
  claude: () => new ClaudeDriver(),
  // `-c` sets Codex config for this app-server process only, so each job gets its own writable roots.
  codex: ({ writableRoots }) =>
    new CodexDriver({
      command: ["codex", ...(writableRoots.length ? ["-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(writableRoots)}`] : [])],
    }),
};
export const drivers: DriverFactory = (tool, sandbox) => driverFor[tool](sandbox);

type Op<K extends Request["op"]> = (jobs: Jobs, request: RequestOf<K>, signal: AbortSignal, roots: Roots, bridge?: Bridge, loadout?: LoadoutService, logins?: Logins, caller?: ConnectorCaller) => Promise<unknown>;

const full = async (jobs: Jobs, id: string) => {
  const job = jobs.get(id);
  return jobView(job, { branch: await jobs.branch(job.id), activity: jobs.lastActivity(job.id), diff: true });
};

const ops: { [K in Request["op"]]: Op<K> } = {
  async "setup-status"(_jobs, _request, _signal, _roots, _bridge, loadout) {
    if (!loadout) throw new PitwallError("daemon_unavailable", "Setup status is not available. Restart the daemon after updating Pitwall.");
    await loadout.sync();
    return { loadout: loadout.status() };
  },
  async run(jobs, request, signal, _roots, _bridge, _loadout, _logins, caller) {
    const job = await jobs.run(request, caller?.connector);
    if (request.wait) await waitForJob(jobs, job.id, request.timeout, signal);
    return full(jobs, job.id);
  },
  async status(jobs, { job }, _signal, _roots, _bridge, loadout, _logins, caller) {
    if (job !== undefined) return full(jobs, job);
    const list = jobs.list(caller).filter((job) => !job.dismissed).map(async (j) => jobView(j, { branch: await jobs.branch(j.id), diff: false }));
    return { jobs: await Promise.all(list), toolUpdates: loadout?.updates?.status() };
  },
  async reply(jobs, request, signal, _roots, bridge) {
    const job = await (bridge ? bridge.reply(request) : jobs.reply(request));
    if (request.wait) await waitForJob(jobs, job.id, request.timeout, signal);
    return full(jobs, job.id);
  },
  async stop(jobs, { job }) {
    return full(jobs, (await jobs.stop(job)).id);
  },
  async prune(jobs, request) {
    return pruneView(await jobs.prune(request));
  },
  async pr(jobs, { job, title, body, base, draft }) {
    return publishJob(jobs, job, { title, body, base, draft });
  },
  async bridge(_jobs, request, signal, _roots, bridge) { return bridge!.call(request.call, signal); },
  async inbox(_jobs, request, _signal, _roots, bridge, _loadout, _logins, caller) { return bridge!.inbox(request.agent, request.after, caller?.connector); },
  async thread(jobs, request, _signal, _roots, bridge) {
    const job = jobs.get(request.job);
    return { job_id: job.id, messages: bridge!.store.listMessages(job.id).map(messageView) };
  },
  async roots(_jobs, _request, _signal, roots) { return roots.list(); },
  async allow(_jobs, request, _signal, roots) { return roots.change("allow", request.path, request.agent); },
  async disallow(_jobs, request, _signal, roots) { return roots.change("disallow", request.path, request.agent); },
  async usage(jobs, _request, _signal, _roots, _bridge, _loadout, logins) {
    return usageView(jobs.workers(), jobs.autoPick(), logins?.githubStatus);
  },
};

async function waitForJob(jobs: Jobs, id: string, seconds: number | undefined, signal: AbortSignal): Promise<void> {
  const job = await jobs.settled(id, { signal, timeoutMs: seconds === undefined ? undefined : seconds * 1000 });
  if (seconds !== undefined && !signal.aborted && ["submitted", "working"].includes(job.state)) {
    throw new PitwallError("wait_timeout", `wait exceeded ${seconds} seconds; the job keeps running`, await full(jobs, id));
  }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Answers one request line. Every failure becomes a coded error, never a thrown one. */
export async function answer(jobs: Jobs, line: string, signal: AbortSignal, log: (line: string) => void, roots: Roots, bridge?: Bridge, loadout?: LoadoutService, logins?: Logins, caller?: ConnectorCaller): Promise<Response> {
  try {
    const request = Request.safeParse(parseJson(line));
    if (!request.success) return { ok: false, error: { code: "bad_args", message: z.prettifyError(request.error) } };
    const data = request.data;
    const target = "job" in data ? data.job : "parent" in data ? data.parent : undefined;
    if (caller && target !== undefined) jobs.get(target, caller);
    const op = ops[request.data.op] as Op<Request["op"]>;
    return { ok: true, result: await op(jobs, request.data, signal, roots, bridge, loadout, logins, caller) };
  } catch (error) {
    if (error instanceof PitwallError) return { ok: false, error: { code: error.code, message: error.message, ...(error.job === undefined ? {} : { job: error.job }) } };
    log(`internal error: ${error instanceof Error ? error.stack : String(error)}`);
    return { ok: false, error: { code: "internal", message: error instanceof Error ? error.message : String(error) } };
  }
}

export function connectorCommands(jobs: Jobs, roots: Roots, bridge: Bridge, log: (line: string) => void, loadout?: LoadoutService, logins?: Logins) {
  const store = bridge.store;
  return new RemoteCommands({ store, execute: (command, agent, request, connector) => {
    const payload = { ...command, agent, wait: false, ...(command.op === "reply" ? { messageId: request } : {}) };
    return answer(jobs, JSON.stringify(payload), new AbortController().signal, log, roots, bridge, loadout, logins, { agent, connector });
  } });
}

/** One JSON request line in, one JSON response line out, per connection. A closed connection cancels a `--wait`. */
function serve(jobs: Jobs, roots: Roots, bridge: Bridge, loadout: LoadoutService, logins: Logins, log: (line: string) => void): Server {
  return createServer((socket) => {
    const abort = new AbortController();
    socket.on("close", () => abort.abort());
    socket.on("error", () => {});
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    lines.once("line", async (line) => {
      lines.close();
      // Keep reading, and dropping, so the client's hang-up still reaches "close".
      socket.resume();
      const response = await answer(jobs, line, abort.signal, log, roots, bridge, loadout, logins);
      if (!socket.destroyed) socket.end(`${JSON.stringify(response)}\n`);
    });
  });
}

const SQLITE_BUSY = 5;

// An exclusive SQLite transaction on a lock file. The OS drops the lock when the process dies, however
// it dies, so a crashed daemon never leaves a lock that the next one has to judge.
function holdLock(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path);
  try {
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined;
    throw error;
  }
}

/** Connects the already-built tailer and paired dashboard to the daemon's durable store. */
export function startServices(paths: Paths, store: Store, log: (line: string) => void, jobs?: Jobs, loadout?: LoadoutService, logins?: Logins, commands?: RemoteCommands): () => Promise<void> {
  const report = (error: unknown) => log(`background service: ${error instanceof Error ? error.message : String(error)}`);
  const stopTailer = startTailer({
    store, dbPath: paths.store, roots: defaultRoots(),
    isTracked: (sessionId) => store.listJobs().some((job) => !job.untracked && job.sessionId === sessionId),
    onError: report,
  });
  let link: Link | undefined;
  let origin: string | undefined;
  const remote = jobs ? remoteJobs({ store, jobs }) : undefined;
  const publishes = jobs ? new PublishCommands({ store, publish: (job) => publishJob(jobs, job) }) : undefined;
  const onCommand: CommandHandler = (message, send, signal) =>
    loadout?.handle(message) || logins?.handle(message) || commands?.handle(message) || publishes?.handle(message) ? undefined : remote?.(message, send, signal);
  const connect = () => {
    try {
      const paired = existsSync(join(paths.home, "link.db")) ? pairedDashboard(paths.home) : undefined;
      const identity = paired && `${paired.url}/${paired.id}`;
      if (identity === origin) return;
      link?.close();
      link = undefined;
      origin = undefined;
      if (paired) {
        link = startLink({ store, home: paths.home, dashboardUrl: paired.url, followStore: true, onError: report, onCommand });
        origin = identity;
      }
    } catch (error) { report(error); }
  };
  connect();
  const pairing = setInterval(connect, 1000);
  const retention = setInterval(() => {
    try { commands?.cleanup(); } catch (error) { report(error); }
  }, 3600_000);
  return async () => {
    clearInterval(pairing);
    clearInterval(retention);
    await publishes?.close();
    link?.close();
    await stopTailer();
  };
}

/**
 * Runs the daemon until SIGTERM or SIGINT. Returns at once when another daemon holds the lock,
 * so starting twice converges to one daemon.
 */
export async function runDaemon(paths: Paths): Promise<void> {
  const log = createLog();
  logProcessErrors(log);
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  mkdirSync(paths.jobs, { recursive: true });
  const lock = holdLock(paths.lock);
  if (!lock) {
    log(`another daemon holds ${paths.lock}; exiting`);
    return;
  }
  // Only the lock holder binds the socket and writes the pid file, so any found now are stale.
  rmSync(paths.socket, { force: true });
  const store = Store.open(paths.store);
  let bridge: Bridge;
  const loadout = new LoadoutService({ store, home: paths.home, jobsDir: paths.jobs, log });
  const logins = new Logins({ store, log });
  const jobs = new Jobs({
    store, mcpServers: (job) => bridge.servers(job), setup: (_job, tool, jobDir) => loadout.setup(tool, jobDir),
    jobsDir: paths.jobs, dataHome: paths.home, config: () => loadConfig(paths.config), drivers: (tool, sandbox) => tool === "claude" ? new ClaudeDriver({ savedLogin: () => store.savedClaudeLogin }) : drivers(tool, sandbox), log,
    onLogin: (tool, reading) => logins.report(tool, reading),
  });
  const updates = new ToolUpdateService({
    store, log, changed: () => loadout.publishUpdates(),
    reserve: (tool, work) => jobs.reserveTool(tool, work),
    refresh: (tool) => loadout.refreshTools(tool),
  });
  loadout.updates = updates;
  bridge = new Bridge(store, paths, jobs, log);
  jobs.reconcile();
  const roots = new Roots(paths, store);
  try {
    roots.recover();
  } catch (error) {
    if (!(error instanceof PitwallError) || error.code !== "bad_config") throw error;
    // A broken config must not prevent status or stop from reaching existing jobs.
    log(error.message);
  }
  const server = serve(jobs, roots, bridge, loadout, logins, log);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(paths.socket, resolve));
  writeFileSync(`${paths.pid}.tmp`, `${process.pid}\n`);
  renameSync(`${paths.pid}.tmp`, paths.pid);
  log(`daemon ${process.pid} listening on ${paths.socket}`);
  loadout.start();
  updates.start();
  logins.start();
  const titles = new Titles({
    store, log, generate: cliGenerate({ dir: join(paths.home, "titles") }),
    enabled: () => { try { return loadConfig(paths.config).generateTitles !== false; } catch { return false; } },
  });
  titles.start();
  const commands = connectorCommands(jobs, roots, bridge, log, loadout, logins);
  const stopServices = startServices(paths, store, log, jobs, loadout, logins, commands);
  let stopping = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: stopping`);
    server.close();
    rmSync(paths.socket, { force: true });
    rmSync(paths.pid, { force: true });
    await bridge.close();
    await commands.close();
    await titles.close();
    await updates.close();
    await jobs.close();
    await loadout.close();
    await logins.close();
    await stopServices();
    store.close();
    lock.close();
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
