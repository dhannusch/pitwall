import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Black-box tests: the real CLI and daemon processes, talking over the real socket.

const main = fileURLToPath(new URL("./cli/main.ts", import.meta.url));
const run = promisify(execFile);

let home: string;
let marker: string;

// The CLI starts its daemon with its own node flags, so this title also marks every daemon a command
// started. A daemon that loses the lock race can still be booting when the test ends, and once the
// winner is gone it would take the lock and outlive the test, so teardown finds daemons by title.
const node = () => [process.execPath, "--disable-warning=ExperimentalWarning", `--title=${marker}`, main] as const;

beforeEach(() => {
  // Short, because a Unix socket path must stay under about 100 bytes.
  home = mkdtempSync(join(tmpdir(), "pw-"));
  marker = `pitwall-test-${basename(home)}`;
});

afterEach(async () => {
  for (let found = marked(); found.length > 0; found = marked()) {
    for (const pid of found) kill(pid, "SIGTERM");
    for (let i = 0; i < 100 && found.some(alive); i++) await sleep(50);
    for (const pid of found) kill(pid, "SIGKILL");
  }
  rmSync(home, { recursive: true, force: true });
});

function marked(): number[] {
  const found = spawnSync("pgrep", ["-f", marker], { encoding: "utf8" });
  return found.stdout.split("\n").filter(Boolean).map(Number);
}

function kill(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

const env = () => ({ ...process.env, PATH: `${home}:${process.env.PATH ?? ""}`, PITWALL_HOME: home, CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude") });
const pitwall = async (...args: string[]) => {
  const [bin, ...flags] = node();
  return JSON.parse((await run(bin, [...flags, ...args], { env: env() })).stdout) as unknown;
};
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
  const [bin, ...flags] = node();
  const child = spawn(bin, [...flags, "daemon"], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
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
  it("starts on request and reuses the same daemon", { timeout: 20_000 }, async () => {
    expect(readPid()).toBeUndefined();
    const answer = await pitwall("start");
    const pid = readPid();
    expect(pid).toBeGreaterThan(0);
    expect(answer).toEqual({ running: true, pid, started: true });
    expect(await pitwall("start")).toEqual({ running: true, pid, started: false });
  });

  it("manages roots over the socket without losing access when config is invalid", { timeout: 20_000 }, async () => {
    const folder = mkdtempSync(join(tmpdir(), "pw-allowed-"));
    try {
      expect(await pitwall("allow", folder, "--agent", "grok")).toMatchObject({ roots: [expect.stringContaining("pw-allowed-")] });
      expect(await pitwall("roots")).toMatchObject({ roots: [expect.stringContaining("pw-allowed-")] });
      expect(await pitwall("disallow", folder)).toEqual({ roots: [] });
      writeFileSync(join(home, "config.json"), "invalid");
      expect(await pitwall("status")).toMatchObject({ jobs: [], toolUpdates: { automatic: false } });
      const pid = readPid()!;
      process.kill(pid, "SIGTERM");
      while (alive(pid)) await sleep(20);
      expect(await pitwall("status")).toMatchObject({ jobs: [], toolUpdates: { automatic: false } });
      await expect(pitwall("roots")).rejects.toMatchObject({ stderr: expect.stringContaining('"code": "bad_config"') });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("lets only one daemon run per home: a second one exits with code 0", { timeout: 20_000 }, async () => {
    const first = daemon();
    await listening(first.output);
    const second = daemon();
    expect(await second.exit).toBe(0);
    expect(second.output()).toContain("another daemon holds");
    expect(readPid()).toBe(first.child.pid);
    expect(await pitwall("status")).toMatchObject({ jobs: [], toolUpdates: { automatic: false } });
  });

  it("starts once when several commands find no daemon at the same time", { timeout: 20_000 }, async () => {
    const answers = await Promise.all([pitwall("status"), pitwall("usage"), pitwall("start"), pitwall("start")]);
    expect(answers[0]).toMatchObject({ jobs: [], toolUpdates: { automatic: false } });
    expect(answers[1]).toMatchObject({ auto: "codex" });
    const pid = readPid();
    expect(pid !== undefined && alive(pid)).toBe(true);
    expect(answers.slice(2)).toEqual([
      { running: true, pid, started: expect.any(Boolean) },
      { running: true, pid, started: expect.any(Boolean) },
    ]);
    const log = readFileSync(join(home, "daemon.log"), "utf8");
    expect(log.match(/listening/g)).toHaveLength(1);
  });

  it("masks uncaught errors, warnings and failed starts in its output", { timeout: 20_000 }, async () => {
    const secrets = ["fake-url-pass", "fake-pass", "FakeOnly".repeat(5)];
    const text = `https://fake-user:${secrets[0]}@example.test password=${secrets[1]}\nBearer ${secrets[2]}`;
    const preload = join(home, "preload.mjs");
    const launch = async (body: string) => {
      writeFileSync(preload, `const text = ${JSON.stringify(text)};\n${body}`);
      const [bin, ...rest] = node();
      const child = spawn(bin, ["--import", preload, ...rest, "daemon"], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
      for (const secret of secrets) expect(out).not.toContain(secret);
      return { code, out };
    };
    // Waits for the pid file, which the daemon writes once it is running.
    const crashed = await launch(`import { existsSync } from "node:fs";
      const timer = setInterval(() => {
        if (!existsSync(${JSON.stringify(join(home, "daemon.pid"))})) return;
        clearInterval(timer);
        process.emitWarning(text);
        setImmediate(() => { void Promise.reject(new Error(text)); });
      }, 20);`);
    expect(crashed.code).toBe(1);
    expect(crashed.out).toContain("warning: Warning: https://[masked URL credentials]@example.test password=[masked secret]\nBearer [masked bearer token]");
    expect(crashed.out).toContain("uncaught exception: Error: https://[masked URL credentials]@example.test");

    const failed = await launch(`import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      fs.mkdirSync = () => { throw new Error(text); }; syncBuiltinESMExports();`);
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.out)).toEqual({ error: { code: "internal", message: "https://[masked URL credentials]@example.test password=[masked secret]\nBearer [masked bearer token]" } });
  });

  it("reports the GitHub login in usage after the daemon checks gh", { timeout: 20_000 }, async () => {
    writeFileSync(join(home, "gh"), '#!/bin/sh\nprintf "%s\\n" "fixture-account"\nexit 0\n', { mode: 0o700 });
    const server = daemon();
    await vi.waitFor(() => expect(server.output()).toContain("login: github is ok"), { timeout: 5000 });

    expect(await pitwall("usage")).toEqual({
      workers: expect.any(Array),
      auto: expect.toBeOneOf(["claude", "codex", null]),
      integrations: { github: { login: "ok" } },
    });
  });

  it("replaces the socket and pid file a killed daemon left behind", { timeout: 20_000 }, async () => {
    await pitwall("status");
    const killed = readPid()!;
    process.kill(killed, "SIGKILL");
    while (alive(killed)) await sleep(20);
    expect(existsSync(join(home, "pitwall.sock"))).toBe(true);
    expect(await pitwall("status")).toMatchObject({ jobs: [], toolUpdates: { automatic: false } });
    const replacement = readPid()!;
    expect(replacement).not.toBe(killed);
    expect(alive(replacement)).toBe(true);
  });
});
