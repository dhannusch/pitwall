// Local P15 acceptance check using the built npm package and real installed CLIs.
// Runs one tiny Codex turn in scratch space. No CLI login token is accessed.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { approve, signIn, wranglerDev } from "./dev.ts";
const exec = promisify(execFile);
const dir = await mkdtemp(join(tmpdir(), "pw-first-run-"));
const home = join(dir, "home");
const out = resolve("dist/release");
const config = join(dir, "wrangler.json");
await writeFile(config, JSON.stringify({ name: "pitwall-local-first-run", main: join(out, "pitwall.js"), compatibility_date: "2026-11-01",
  durable_objects: { bindings: [{ name: "OWNER", class_name: "Owner" }] }, migrations: [{ tag: "v1", new_sqlite_classes: ["Owner"] }] }));
const adminKey = randomBytes(32).toString("hex");
const dev = await wranglerDev(config, join(dir, "dashboard"), { PITWALL_ADMIN_KEY: adminKey });
let daemonPid: number | undefined;
try {
  const cookie = await signIn(dev.origin, adminKey);
  const npm = join(dirname(process.execPath), "npm");
  const packed = JSON.parse((await exec(npm, ["pack", "--json", "--ignore-scripts", "--pack-destination", dir], { cwd: join(out, "package") })).stdout) as { filename: string }[];
  await exec(npm, ["install", "--ignore-scripts", "--offline", "--prefix", join(dir, "client"), join(dir, packed[0]!.filename)]);
  const manifest = JSON.parse(await readFile(join(out, "manifest.json"), "utf8")) as { npm: { name: string } };
  const cli = join(dir, "client/node_modules", manifest.npm.name, "cli/main.js");
  const env = { ...process.env, PITWALL_HOME: home };
  const run = () => new Promise<unknown>((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, "init", dev.origin, "--worker", "codex"], { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const approvals: Promise<unknown>[] = [];
    let approved = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error("Onboarding exceeded three minutes")); }, 180000);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => {
      stderr += String(chunk);
      const code = /Enter ([A-Z0-9-]+) at http:\/\/127\.0\.0\.1:\d+\/pair/.exec(stderr)?.[1];
      if (code && !approved) { approved = true; approvals.push(approve(dev.origin, cookie, code)); }
    });
    child.on("error", reject);
    child.on("close", async code => {
      clearTimeout(timer);
      await Promise.all(approvals);
      if (code !== 0) return reject(new Error(`init failed with ${code}; inspect the private temporary test directory`));
      try { resolveRun(JSON.parse(stdout)); } catch { reject(new Error("init returned invalid JSON")); }
    });
  });
  const Ready = z.object({ status: z.literal("ready"), job: z.string(), daemon_id: z.string(), skill: z.string() });
  const first = Ready.parse(await run());
  daemonPid = Number((await readFile(join(home, "daemon.pid"), "utf8")).trim());
  const second = Ready.parse(await run());
  if (first.job !== second.job) throw new Error("Repeating init created a second test job");
  const state = await (await fetch(`${dev.origin}/api/state`, { headers: { cookie } })).json() as { jobs: { id: string; state: string; result?: { summary: string; files: string[] } }[] };
  const job = state.jobs.find(job => job.id === first.job);
  if (job?.state !== "completed" || job.result?.summary.trim() !== "PITWALL-READY" || job.result.files.length) throw new Error("The completed scratch test did not reach the dashboard");
  const report = { check: "local-built-package-first-run", worker: "codex", ready: true, sameJobOnRerun: true,
    dashboardReceivedResult: true, filesChanged: 0, skillWritten: (await readFile(first.skill, "utf8")).includes("name: pitwall") };
  console.log(JSON.stringify(report, null, 2));
  console.log("PASS: installed CLI completed setup and reused its test job");
} finally {
  if (!daemonPid) { try { daemonPid = Number((await readFile(join(home, "daemon.pid"), "utf8")).trim()); } catch {} }
  if (daemonPid && Number.isSafeInteger(daemonPid) && daemonPid > 1) { try { process.kill(daemonPid, "SIGTERM"); } catch {} }
  await dev.stop();
  await rm(dir, { recursive: true, force: true });
}
