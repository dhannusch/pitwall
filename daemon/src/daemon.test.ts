import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Black-box tests: the real CLI and daemon processes, talking over the real socket.

const main = fileURLToPath(new URL("./cli/main.ts", import.meta.url));
const node = [process.execPath, "--disable-warning=ExperimentalWarning", main] as const;
const run = promisify(execFile);

let home: string;
// Every daemon a test started, so none outlives it, even when the machine is slow.
const daemons = new Set<number>();

beforeEach(() => {
  // Short, because a Unix socket path must stay under about 100 bytes.
  home = mkdtempSync(join(tmpdir(), "pw-"));
});

afterEach(async () => {
  const pid = readPid();
  if (pid !== undefined) daemons.add(pid);
  for (const daemon of daemons) if (alive(daemon)) process.kill(daemon, "SIGTERM");
  for (let i = 0; i < 100 && [...daemons].some(alive); i++) await sleep(50);
  for (const daemon of daemons) if (alive(daemon)) process.kill(daemon, "SIGKILL");
  daemons.clear();
  rmSync(home, { recursive: true, force: true });
});

const env = () => ({ ...process.env, PITWALL_HOME: home });
const pitwall = async (...args: string[]) => JSON.parse((await run(node[0], [...node.slice(1), ...args], { env: env() })).stdout) as unknown;
const readPid = () => (existsSync(join(home, "daemon.pid")) ? Number(readFileSync(join(home, "daemon.pid"), "utf8")) : undefined);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function daemon() {
  const child = spawn(node[0], [...node.slice(1), "daemon"], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
  if (child.pid !== undefined) daemons.add(child.pid);
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  const exit = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return { child, exit, output: () => out };
}

async function listening(output: () => string) {
  for (let i = 0; i < 200 && !output().includes("listening"); i++) await sleep(25);
  expect(output()).toContain("listening");
}

describe("the daemon", () => {
  it("lets only one daemon run per home: a second one exits with code 0", { timeout: 20_000 }, async () => {
    const first = daemon();
    await listening(first.output);
    const second = daemon();
    expect(await second.exit).toBe(0);
    expect(second.output()).toContain("another daemon holds");
    expect(readPid()).toBe(first.child.pid);
    expect(await pitwall("status")).toEqual({ jobs: [] });
  });

  it("starts once when several commands find no daemon at the same time", { timeout: 20_000 }, async () => {
    const answers = await Promise.all([pitwall("status"), pitwall("usage"), pitwall("status")]);
    expect(answers[0]).toEqual({ jobs: [] });
    expect(answers[1]).toMatchObject({ auto: "codex" });
    const pid = readPid();
    expect(pid !== undefined && alive(pid)).toBe(true);
    const log = readFileSync(join(home, "daemon.log"), "utf8");
    expect(log.match(/listening/g)).toHaveLength(1);
  });

  it("replaces the socket and pid file a killed daemon left behind", { timeout: 20_000 }, async () => {
    await pitwall("status");
    const killed = readPid()!;
    process.kill(killed, "SIGKILL");
    while (alive(killed)) await sleep(20);
    expect(existsSync(join(home, "pitwall.sock"))).toBe(true);
    expect(await pitwall("status")).toEqual({ jobs: [] });
    const replacement = readPid()!;
    expect(replacement).not.toBe(killed);
    expect(alive(replacement)).toBe(true);
  });
});
