import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Paths } from "../config.ts";
import { PitwallError, Response, type Request } from "./wire.ts";

const START_TIMEOUT_MS = 15_000;
const main = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./main.ts" : "../cli/main.js", import.meta.url));

/** Sends one request to the daemon, starting the daemon first if nothing answers on its socket. */
export async function call(paths: Paths, request: Request): Promise<Response> {
  const { socket } = await connectOrStart(paths);
  socket.setEncoding("utf8");
  socket.write(`${JSON.stringify(request)}\n`);
  let body = "";
  for await (const chunk of socket) body += chunk;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = undefined;
  }
  const response = Response.safeParse(parsed);
  if (!response.success) {
    throw new PitwallError("daemon_unavailable", `the daemon closed the connection without an answer; see ${paths.log}`);
  }
  return response.data;
}

type Dial = { socket: Socket } | { error: NodeJS.ErrnoException };

function dial(path: string): Promise<Dial> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      resolve({ socket });
    });
    socket.once("error", (error) => resolve({ error }));
  });
}

// No socket file, or a file nobody listens on: a daemon is not running.
const notRunning = new Set(["ENOENT", "ECONNREFUSED"]);

export async function daemonRunning(paths: Paths): Promise<boolean> {
  const result = await dial(paths.socket);
  if (!("socket" in result)) return false;
  result.socket.destroy();
  return true;
}

export async function start(paths: Paths): Promise<{ running: true; pid: number | null; started: boolean }> {
  const { socket, childPid } = await connectOrStart(paths);
  socket.destroy();
  const pid = daemonPid(paths);
  return { running: true, pid, started: pid !== null && pid === childPid };
}

async function connectOrStart(paths: Paths): Promise<{ socket: Socket; childPid?: number }> {
  const first = await dial(paths.socket);
  if ("socket" in first) return { socket: first.socket };
  if (!notRunning.has(first.error.code ?? "")) {
    throw new PitwallError("daemon_unavailable", `cannot reach the daemon at ${paths.socket}: ${first.error.message}`);
  }
  const daemon = startDaemon(paths);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(50);
    const next = await dial(paths.socket);
    if ("socket" in next) return { socket: next.socket, childPid: daemon.pid };
    // Exit code 0 means another daemon won the lock, so keep dialing until it listens.
    const code = daemon.exitCode();
    if (code !== null && code !== 0) {
      throw new PitwallError("daemon_unavailable", `the daemon exited with code ${code}. Last log lines:\n${tail(paths.log)}`);
    }
  }
  throw new PitwallError("daemon_unavailable", `the daemon did not start within ${START_TIMEOUT_MS / 1000} s; see ${paths.log}`);
}

function daemonPid(paths: Paths): number | null {
  try {
    const pid = Number(readFileSync(paths.pid, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function startDaemon(paths: Paths): { pid: number | undefined; exitCode: () => number | null } {
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const log = openSync(paths.log, "a");
  const env: NodeJS.ProcessEnv = { ...process.env, PITWALL_HOME: paths.home };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const child = spawn(process.execPath, [...process.execArgv, main, "daemon"], {
    detached: true,
    stdio: ["ignore", log, log],
    cwd: paths.home,
    env,
  });
  closeSync(log);
  let exitCode: number | null = null;
  child.once("error", () => (exitCode = 1));
  child.once("exit", (code) => (exitCode = code ?? 1));
  child.unref();
  return { pid: child.pid, exitCode: () => exitCode };
}

function tail(path: string): string {
  try {
    return readFileSync(path, "utf8").trimEnd().split("\n").slice(-10).join("\n");
  } catch {
    return "(no log)";
  }
}
