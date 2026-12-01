// Real daemon, direct CLI sessions, and a local dashboard with a 30-second network cut.
// Run inside the logged-in Linux container: node daemon/scripts/integration-live.ts
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { approve, signIn, startProxy, wranglerDev } from "../../dashboard/scripts/dev.ts";
import { workerEnv } from "../src/drivers/env.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "pw-int-"));
const work = realpathSync(mkdtempSync(join(tmpdir(), "pw-direct-")));
const env = { ...process.env, PITWALL_HOME: home };
const admin = randomBytes(24).toString("base64url");
const dev = await wranglerDev("wrangler.jsonc", join(home, "dashboard"), { PITWALL_ADMIN_KEY: admin });
const proxy = await startProxy(new URL(dev.origin));
const cookie = await signIn(dev.origin, admin);
let checks = 0;
function check(name: string, pass: boolean) {
  if (!pass) throw new Error(`FAIL ${name}`);
  checks++;
  console.log(`PASS ${name}`);
}
type Job = { job_id: string; session_id?: string; worker: string; dir: string; state: string; untracked?: boolean };
const pitwall = async (...args: string[]) => JSON.parse((await run(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...args], { env, maxBuffer: 32 << 20, timeout: 120_000 })).stdout);
const jobs = async () => (await pitwall("status")).jobs as Job[];
async function until(test: () => Promise<boolean>, label: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await sleep(250);
  }
  throw new Error(`timed out: ${label}`);
}
const killDaemon = () => { try { process.kill(Number(readFileSync(join(home, "daemon.pid"), "utf8")), "SIGTERM"); } catch {} };
try {
  await pitwall("status");
  const pairing = run(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "pair", proxy.origin], { env, timeout: 60_000 });
  let approved = false;
  let approval: Promise<void> | undefined;
  pairing.child.stderr?.on("data", (data: Buffer) => {
    const code = /Enter (\S+) at /.exec(data.toString())?.[1];
    if (code && !approved) { approved = true; approval = approve(dev.origin, cookie, code); }
  });
  const { daemon_id: daemonId } = JSON.parse((await pairing).stdout) as { daemon_id: string };
  await approval;
  check("CLI pairs an already-running daemon", !!daemonId);
  await pitwall("allow", work);
  const directEnv = workerEnv(process.env, ["CLAUDE_CODE_OAUTH_TOKEN"]);
  for (const [bin, args] of [["claude", ["-p", "--setting-sources", "", "Say hi in one word."]], ["codex", ["exec", "--skip-git-repo-check", "Say hi in one word."]]] as const) {
    const task = run(bin, [...args], { cwd: work, env: directEnv, timeout: 90_000 });
    task.child.stdin?.end();
    await task;
  }
  await until(async () => {
    const current = await jobs();
    return ["claude", "codex"].every((tool) => current.some((j) => j.dir === work && j.worker === tool && j.untracked && j.state === "completed"));
  }, "direct jobs");
  const direct = (await jobs()).filter((j) => j.dir === work);
  check("both direct CLI runs appear in daemon status", ["claude", "codex"].every((tool) => direct.some((j) => j.worker === tool && j.untracked && j.state === "completed")));
  const tracked = await pitwall("run", "Say hi in one word.", "--worker", "claude", "--wait", "--timeout", "90") as Job;
  check("tracked job completes", tracked.state === "completed");
  await sleep(6500);
  check("tailer skips the tracked session", (await jobs()).filter((j) => j.session_id === tracked.session_id).length === 1);
  proxy.cut("block");
  console.log("Network cut for 30 seconds; changing roots and restarting daemon while offline.");
  await pitwall("disallow", work);
  await pitwall("allow", work);
  killDaemon();
  await sleep(1000);
  await pitwall("status");
  await sleep(30_000);
  proxy.restore();
  const read = async (path: string) => (await (await fetch(`${dev.origin}${path}`, { headers: { cookie } })).json());
  const events = () => read(`/api/events?daemon=${daemonId}&job=daemon`) as Promise<{ id: string }[]>;
  await until(async () => (await events()).length === 3, "offline root-change replay");
  const audit = await events();
  check("audit changes survive offline daemon restart exactly once", audit.length === 3 && new Set(audit.map((e) => e.id)).size === 3);
  const expected = [...direct.map((j) => j.job_id), tracked.job_id];
  await until(async () => {
    const state = await read("/api/state") as { jobs: { id: string; state: string }[] };
    return expected.every((id) => state.jobs.some((j) => j.id === id && j.state === "completed"));
  }, "job replay");
  check("dashboard receives tracked and untracked jobs", true);
  console.log(`${checks}/${checks} integration checks passed`);
} finally {
  killDaemon();
  await sleep(1000);
  proxy.close();
  await dev.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
