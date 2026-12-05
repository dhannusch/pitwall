import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkerId, type Tool } from "@pitwall/protocol";
import {
  Logins,
  claudeReading,
  codexReading,
  nextLogin,
  readDeviceCode,
  runDeviceLogin,
  type DeviceCode,
  type DeviceResult,
  type Login,
  type Reading,
  type RunOptions,
} from "./logins.ts";
import { Store } from "./store/store.ts";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const recorded = readFileSync(join(fixtures, "codex-device-auth.txt"), "utf8");
const device: DeviceCode = { url: "https://auth.openai.com/codex/device", code: "J2MB-4GQHL" };

describe("nextLogin", () => {
  // The table in DESIGN.md, "Login state", row by row.
  const table: Record<Login, Record<Reading, Login>> = {
    ok: { valid: "ok", present: "ok", absent: "missing", rejected: "expired", unknown: "ok" },
    expired: { valid: "ok", present: "expired", absent: "missing", rejected: "expired", unknown: "expired" },
    missing: { valid: "ok", present: "ok", absent: "missing", rejected: "expired", unknown: "missing" },
  };
  const cases = Object.entries(table).flatMap(([login, row]) => Object.entries(row).map(([reading, next]) => [login, reading, next] as [Login, Reading, Login]));
  it.each(cases)("%s with a %s reading becomes %s", (login, reading, next) => {
    expect(nextLogin(login, reading)).toBe(next);
  });
});

describe("claudeReading", () => {
  it("reads claude auth status --json", () => {
    // Recorded in a fresh container, exit code 1.
    expect(claudeReading('{\n  "loggedIn": false,\n  "authMethod": "none",\n  "apiProvider": "firstParty"\n}\n')).toBe("absent");
    // The shape a signed-in computer prints, with made-up account fields.
    expect(claudeReading(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "owner@example.invalid", orgId: "org", orgName: "Org", subscriptionType: "pro" }))).toBe("present");
  });

  it("says nothing when the answer is missing or unreadable", () => {
    expect(claudeReading(undefined)).toBe("unknown");
    expect(claudeReading("")).toBe("unknown");
    expect(claudeReading("Not logged in. Run claude auth login to authenticate.")).toBe("unknown");
  });
});

describe("codexReading", () => {
  // Answers recorded from codex app-server 0.172.0, with account fields left out.
  const signedOut = { ok: true as const, value: { account: null, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } };
  const signedIn = { ok: true as const, value: { account: { type: "chatgpt", planType: "plus", workspaceName: null }, requiresOpenaiAuth: true } };
  const limits = { ok: true as const, value: { rateLimits: { limitId: "codex", primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1796413171 } } } };
  const notRefreshed = { ok: false as const, message: "Your access token could not be refreshed. Please log out and sign in again." };
  const unauthorized = { ok: false as const, message: 'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; content-type=application/json; body={"detail":"Could not parse your authentication token. Please try signing in again."}' };
  const offline = { ok: false as const, message: "failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)" };

  it.each([
    ["no login", signedOut, { ok: false as const, message: "codex account authentication required to read rate limits" }, "absent"],
    ["a login the server accepts", signedIn, limits, "valid"],
    ["a login whose refresh the server refuses", notRefreshed, unauthorized, "rejected"],
    ["a login whose usage read the server refuses", signedIn, unauthorized, "rejected"],
    ["a login the server could not be asked about", signedIn, offline, "present"],
    ["an API key login, which has no server check", { ok: true as const, value: { account: { type: "apiKey" } } }, offline, "present"],
    ["no answer at all", undefined, undefined, "unknown"],
    ["an account read that failed for another reason", { ok: false as const, message: "internal error" }, undefined, "unknown"],
  ] as const)("reads %s", (_, account, rateLimits, reading) => {
    expect(codexReading(account, rateLimits)).toBe(reading);
  });
});

describe("readDeviceCode", () => {
  it("finds the URL and code in a recorded codex login --device-auth, color codes and all", () => {
    expect(recorded).toContain("\x1b[94m");
    expect(readDeviceCode(recorded)).toEqual(device);
  });

  it("finds nothing until both have arrived", () => {
    expect(readDeviceCode(recorded.slice(0, recorded.indexOf("2. Enter")))).toBeUndefined();
    expect(readDeviceCode("   J2MB-4GQHL\n")).toBeUndefined();
  });

  it("waits for a complete code line across arbitrary pipe chunks", () => {
    const prefix = "https://auth.openai.com/codex/device\nABCD-EFGH";
    expect(readDeviceCode(prefix)).toBeUndefined();
    expect(readDeviceCode(prefix + "J\n")).toEqual({ url: device.url, code: "ABCD-EFGHJ" });
  });

  it("reads only whole lines that match exactly", () => {
    const lines = (...text: string[]) => text.join("\n");
    expect(readDeviceCode(lines("Open https://auth.openai.com/codex/device now", "   J2MB-4GQHL"))).toBeUndefined();
    expect(readDeviceCode(lines("https://auth.openai.com/codex/device", "Your code is J2MB-4GQHL"))).toBeUndefined();
    expect(readDeviceCode(lines("https://evil.example/codex/device", "J2MB-4GQHL"))).toBeUndefined();
    expect(readDeviceCode(lines("https://auth.openai.com/codex/device?user_code=J2MB-4GQHL", "J2MB-4GQHL"))).toBeUndefined();
  });

  it("passes nothing but the two strings, whatever else the output holds", () => {
    const secret = `sk-proj-${"Z".repeat(48)}`;
    const found = readDeviceCode(`access_token=${secret}\r\n${secret}\r\n${recorded.replaceAll("\n", "\r\n")}`);
    expect(found).toEqual(device);
    expect(JSON.stringify(found)).not.toContain("sk-");
  });
});

describe("runDeviceLogin", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "pitwall-device-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const pidFile = () => join(dir, "pid");
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const run = (mode: string, options: Partial<RunOptions> & { lifetimeMs?: number } = {}) => {
    const codes: DeviceCode[] = [];
    const abort = new AbortController();
    const done = runDeviceLogin(
      { command: [process.execPath, join(fixtures, "device-login-fake.mjs"), mode, pidFile()], lifetimeMs: options.lifetimeMs ?? 60_000 },
      { signal: options.signal ?? abort.signal, onCode: (code) => codes.push(code), codeWithinMs: options.codeWithinMs ?? 10_000 },
    );
    return { codes, abort, done };
  };
  const pid = async () => {
    for (let i = 0; i < 200 && !existsSync(pidFile()); i++) await sleep(10);
    return Number(readFileSync(pidFile(), "utf8"));
  };

  it("shows the code, then ends well when the tool exits 0", async () => {
    const { codes, done } = run("exit-0");
    expect(await done).toEqual({ ok: true });
    expect(codes).toEqual([device]);
  });

  it("fails as tool-error when the tool exits with an error after the code", async () => {
    const { codes, done } = run("exit-1");
    expect(await done).toEqual({ ok: false, reason: "tool-error" });
    expect(codes).toEqual([device]);
  });

  it("fails as unreadable when the tool ends without a code", async () => {
    const { codes, done } = run("no-code");
    expect(await done).toEqual({ ok: false, reason: "unreadable" });
    expect(codes).toEqual([]);
  });

  it("stops a tool that shows no code in time", async () => {
    // Long enough for the fake to start and write its pid on a busy machine.
    const { done } = run("silent", { codeWithinMs: 2_000 });
    const started = await pid();
    expect(await done).toEqual({ ok: false, reason: "unreadable" });
    expect(alive(started)).toBe(false);
  });

  it("stops the tool when the code expires", async () => {
    const { codes, done } = run("wait", { lifetimeMs: 300 });
    const started = await pid();
    expect(await done).toEqual({ ok: false, reason: "expired" });
    expect(codes).toEqual([device]);
    expect(alive(started)).toBe(false);
  });

  it("stops the tool on cancel and names the reason it was given", async () => {
    const { codes, abort, done } = run("wait");
    const started = await pid();
    while (codes.length === 0) await sleep(10);
    abort.abort("canceled");
    expect(await done).toEqual({ ok: false, reason: "canceled" });
    expect(alive(started)).toBe(false);
  });

  it("hands on only the URL and code when the tool prints a token too", async () => {
    const { codes, done } = run("secret");
    expect(await done).toEqual({ ok: true });
    expect(codes).toEqual([device]);
  });

  it("fails as tool-error when the tool is not installed", async () => {
    const result = await runDeviceLogin({ command: ["/nonexistent/codex", "login", "--device-auth"], lifetimeMs: 1000 }, { signal: new AbortController().signal, onCode: () => {} });
    expect(result).toEqual({ ok: false, reason: "tool-error" });
  });
});

describe("Logins", () => {
  let home: string;
  let store: Store;
  let readings: Record<Tool, Reading[]>;
  let gates: Partial<Record<Tool, Promise<void>>>;
  let runs: { options: RunOptions; finish: (result: DeviceResult) => void }[];
  let logins: Logins;
  const now = new Date("2026-12-04T15:30:00.000Z");
  const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const other = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pitwall-logins-"));
    store = Store.open(join(home, "store.db"));
    for (const tool of ["claude", "codex"] as const) store.upsertWorker({ id: WorkerId.parse(tool), tool, plan: "unknown", login: "ok", limits: [] });
    readings = { claude: [], codex: [] };
    gates = {};
    runs = [];
    logins = new Logins({
      store,
      claude: false,
      now: () => now,
      check: async (tool) => {
        await gates[tool];
        return readings[tool].shift() ?? "unknown";
      },
      // Like the real one, a run ends once its signal aborts.
      run: (_method, options) => new Promise((resolve) => {
        runs.push({ options, finish: resolve });
        options.signal.addEventListener("abort", () => resolve({ ok: false, reason: "canceled" }));
      }),
    });
  });
  afterEach(async () => {
    await logins.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });

  const login = (tool: Tool) => store.listWorkers().find((w) => w.tool === tool)!.login;
  const sent = () => store.changesAfter(0, 1000).map((c) => c.message);
  const flows = () => sent().flatMap((m) => (m.type === "login.flow" ? [{ tool: m.tool, ...m.flow }] : []));
  const workerLogins = () => sent().flatMap((m) => (m.type === "worker.update" ? [`${m.worker.tool}:${m.worker.login}`] : []));
  const settle = () => sleep(20);
  const start = (tool: Tool, flow = id) => logins.handle({ type: "login.start", seq: 1, tool, flow });

  it("checks every tool at start and records what it finds", async () => {
    readings = { claude: ["present"], codex: ["absent"] };
    logins.start();
    await settle();
    expect([login("claude"), login("codex")]).toEqual(["ok", "missing"]);
  });

  it("marks a login refused in a turn as expired when the check still finds it, and as missing when it does not", async () => {
    readings = { claude: ["present"], codex: ["absent"] };
    logins.report("claude", "rejected");
    logins.report("codex", "rejected");
    await settle();
    expect([login("claude"), login("codex")]).toEqual(["expired", "missing"]);
    // No passing state: the dashboard never saw codex as expired, so it sends no expired push.
    expect(workerLogins()).not.toContain("codex:expired");
  });

  it("keeps an expired Claude login until a turn works or the owner says they signed in", async () => {
    readings.claude = ["present", "present", "present", "present"];
    logins.report("claude", "rejected");
    await settle();
    await logins.check("claude");
    expect(login("claude")).toBe("expired");
    expect(logins.handle({ type: "login.check", seq: 1, tool: "claude" })).toBe(true);
    await settle();
    expect(login("claude")).toBe("ok");
    logins.report("claude", "rejected");
    await settle();
    expect(login("claude")).toBe("expired");
    logins.report("claude", "valid");
    expect(login("claude")).toBe("ok");
  });

  it("does not clear a refused login when the owner's check cannot run", async () => {
    logins.report("claude", "rejected");
    await settle();
    expect(login("claude")).toBe("expired");
    logins.handle({ type: "login.check", seq: 1, tool: "claude" });
    await settle();
    expect(login("claude")).toBe("expired");
  });

  it("turns runner exceptions into a fixed failure without logging their text", async () => {
    await logins.close();
    const lines: string[] = [];
    logins = new Logins({ store, log: line => lines.push(line), run: async () => { throw new Error("fake-secret-output"); } });
    start("codex");
    await settle();
    expect(flows().at(-1)).toMatchObject({ state: "failed", reason: "tool-error" });
    expect(lines.join(" ")).not.toContain("fake-secret-output");
  });

  it("drops a check that newer evidence overtook", async () => {
    let release = () => {};
    gates.codex = new Promise((resolve) => (release = resolve));
    readings.codex = ["valid"];
    const slow = logins.check("codex");
    logins.report("codex", "rejected");
    readings.codex.push("rejected");
    release();
    await slow;
    await settle();
    expect(login("codex")).toBe("expired");
  });

  it("runs Codex's device sign-in and reports each step, then the confirmed result", async () => {
    expect(start("codex")).toBe(true);
    await settle();
    expect(runs).toHaveLength(1);
    runs[0]!.options.onCode(device);
    readings.codex = ["valid"];
    store.upsertWorker({ ...store.listWorkers().find((w) => w.tool === "codex")!, login: "missing" });
    runs[0]!.finish({ ok: true });
    await settle();
    expect(flows()).toEqual([
      { tool: "codex", state: "starting", id, at: now },
      { tool: "codex", state: "waiting", id, at: now, ...device, expiresAt: new Date(now.getTime() + 15 * 60_000) },
      { tool: "codex", state: "succeeded", id, at: now },
    ]);
    expect(login("codex")).toBe("ok");
  });

  it("fails a sign-in whose command ended well but left no login", async () => {
    start("codex");
    await settle();
    readings.codex = ["absent"];
    runs[0]!.finish({ ok: true });
    await settle();
    expect(flows().at(-1)).toEqual({ tool: "codex", state: "failed", id, at: now, reason: "tool-error" });
  });

  it("passes the tool's failure on as a fixed reason", async () => {
    start("codex");
    await settle();
    runs[0]!.finish({ ok: false, reason: "expired" });
    await settle();
    expect(flows().at(-1)).toEqual({ tool: "codex", state: "failed", id, at: now, reason: "expired" });
  });

  it("runs one sign-in per tool, and shows the running one to a second request", async () => {
    start("codex");
    await settle();
    runs[0]!.options.onCode(device);
    start("codex", other);
    await settle();
    expect(runs).toHaveLength(1);
    expect(flows().at(-1)).toMatchObject({ state: "waiting", id, code: device.code });
  });

  it("cancels a sign-in at once and ignores what the tool says after", async () => {
    start("codex");
    await settle();
    logins.handle({ type: "login.cancel", seq: 1, tool: "codex", flow: other });
    expect(runs[0]!.options.signal.aborted).toBe(false);
    logins.handle({ type: "login.cancel", seq: 1, tool: "codex", flow: id });
    expect(runs[0]!.options.signal.aborted).toBe(true);
    expect(flows().at(-1)).toEqual({ tool: "codex", state: "failed", id, at: now, reason: "canceled" });
    runs[0]!.finish({ ok: false, reason: "canceled" });
    start("codex", other);
    await settle();
    expect(runs).toHaveLength(2);
    expect(flows().map((f) => `${f.id === id ? "first" : "second"} ${f.state}`)).toEqual(["first starting", "first failed", "second starting"]);
  });

  it("refuses a sign-in for a tool that has no device sign-in", async () => {
    start("claude");
    expect(runs).toHaveLength(0);
    expect(flows()).toEqual([{ tool: "claude", state: "failed", id, at: now, reason: "unsupported" }]);
  });

  it("ends a running sign-in as interrupted when the daemon stops", async () => {
    start("codex");
    await settle();
    const closing = logins.close();
    runs[0]!.finish({ ok: false, reason: "interrupted" });
    await closing;
    expect(flows().at(-1)).toEqual({ tool: "codex", state: "failed", id, at: now, reason: "interrupted" });
  });

  it("ignores messages that are not about sign-in", () => {
    expect(logins.handle({ type: "job.stop", seq: 1, job: "job-1" as never })).toBe(false);
  });
});
