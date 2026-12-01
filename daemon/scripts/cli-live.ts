// Live check for the pitwall CLI and daemon, against the installed and logged-in claude and codex.
// The script plays the hiring agent: it only runs the `pitwall` bin and reads its JSON.
//
//   node scripts/cli-live.ts [--workers claude,codex] [--keep]
//
// For each worker it runs `run --detach`, polls `status` until the worker is busy, sends `reply`,
// then `stop`. Then it runs one tiny `run --wait` job that commits on its branch, restarts the
// daemon with SIGKILL, and continues that job with `reply --wait`, which resumes the session.
//
// PITWALL_HOME is a fresh folder under $TMPDIR. The fixture repo lives in node_modules/.cache,
// outside /tmp and $TMPDIR, because Codex's sandbox may write there and that would hide a blocked
// git write. The daemon needs a Unix socket, so run this outside any sandbox. Exits 0 only when
// every check passes.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { workers: { type: "string", default: "claude,codex" }, keep: { type: "boolean", default: false } },
});
const workers = values.workers.split(",");

const MIN = 60_000;
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const bin = join(repoRoot, "node_modules", ".bin", "pitwall");
const home = mkdtempSync(join(tmpdir(), "pw-live-"));
const fixtures = join(repoRoot, "node_modules", ".cache", "pitwall-live", String(Date.now()));
const app = join(fixtures, "app");
// Outside every git repo. A folder under node_modules would sit inside this repo, and count as part of it.
const plain = mkdtempSync(join(tmpdir(), "pw-plain-"));

type Job = {
  job_id: string;
  state: string;
  worker: string;
  dir: string;
  branch?: string;
  session_id?: string;
  activity?: { kind: string; line: string };
  result?: { summary: string; files: string[]; diff?: string };
};
type Answer = { code: number; out: unknown; err: { error?: { code: string; message: string } } };
type Check = [name: string, pass: boolean, detail?: unknown];

const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: unknown) => {
  checks.push([name, pass, detail]);
  const suffix = detail === undefined ? "" : ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})`.slice(0, 300);
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${suffix}`);
};

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

function pitwall(...args: string[]): Promise<Answer> {
  return new Promise((resolve) => {
    execFile(bin, args, { env: { ...process.env, PITWALL_HOME: home, PITWALL_AGENT: "cli-live" }, maxBuffer: 64 << 20 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: parse(stdout), err: parse(stderr) as Answer["err"] });
    });
  });
}

const job = (answer: Answer) => answer.out as Job;
const brief = (j: Job) => ({ job_id: j.job_id, state: j.state, worker: j.worker, branch: j.branch, files: j.result?.files, summary: j.result?.summary?.slice(0, 120) });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
const daemonPid = () => Number(readFileSync(join(home, "daemon.pid"), "utf8"));

function makeFixture() {
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "README.md"), "# Fixture\n\nA scratch repo for the Pitwall CLI live check.\n");
  // A long step that is not a bare `sleep`, which Claude Code moves to the background.
  writeFileSync(join(app, "wait.js"), "const s = Number(process.argv[2] ?? 10); console.log(`waiting ${s}s`); setTimeout(() => console.log('waited'), s * 1000);\n");
  git(app, "init", "-q");
  git(app, "config", "user.name", "pitwall-live");
  git(app, "config", "user.email", "pitwall-live@example.invalid");
  git(app, "config", "commit.gpgsign", "false");
  git(app, "add", ".");
  git(app, "commit", "-qm", "fixture");
}

async function poll(id: string, until: (j: Job) => boolean, timeoutMs: number): Promise<Job> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const current = job(await pitwall("status", id));
    if (until(current) || performance.now() > deadline) return current;
    await sleep(1000);
  }
}

async function errors() {
  console.log("\n== errors");
  const outside = await pitwall("run", "--dir", "/", "x");
  check("a dir outside the roots exits 1 with dir_not_allowed", outside.code === 1 && outside.err.error?.code === "dir_not_allowed", outside.err);
  const outsideGit = await pitwall("run", "--dir", plain, "x");
  check("a dir outside git exits 1 with not_a_repo", outsideGit.code === 1 && outsideGit.err.error?.code === "not_a_repo", outsideGit.code === 0 ? outsideGit.out : outsideGit.err);
  if (outsideGit.code === 0) await pitwall("stop", job(outsideGit).job_id);
  const noTask = await pitwall("run");
  check("a run without a task exits 2 with bad_args", noTask.code === 2 && noTask.err.error?.code === "bad_args", noTask.err);
  const missing = await pitwall("status", "job-nope");
  check("an unknown job exits 1 with job_not_found", missing.code === 1 && missing.err.error?.code === "job_not_found", missing.err);
}

async function steerAndStop(worker: string) {
  console.log(`\n== ${worker}: run --detach, status, reply, stop`);
  const t0 = performance.now();
  const started = await pitwall(
    "run", "--detach", "--worker", worker, "--dir", app,
    "Run the shell command `node wait.js 30` in the foreground and wait for it to finish. Then create color.txt containing only the word blue.",
  );
  const id = job(started).job_id;
  check(`${worker}: run --detach answers at once with the job`, started.code === 0 && /^job-/.test(id ?? "") && job(started).state === "submitted", { ms: Math.round(performance.now() - t0), ...brief(job(started)) });
  const busy = await poll(id, (j) => !["submitted", "working"].includes(j.state) || /wait\.js/.test(j.activity?.line ?? ""), 5 * MIN);
  check(`${worker}: status shows the job working on wait.js`, busy.state === "working" && /wait\.js/.test(busy.activity?.line ?? ""), { state: busy.state, activity: busy.activity, session_id: busy.session_id });
  const replied = await pitwall("reply", id, "Change of plan: color.txt must contain only the word green.", "--wait", "--timeout", "0.01");
  const snapshot = (replied.err.error as { job?: Job } | undefined)?.job;
  check(`${worker}: reply --wait times out with the running job`, replied.code === 1 && replied.err.error?.code === "wait_timeout" && snapshot?.job_id === id && snapshot.state === "working", replied.err);
  check(`${worker}: timeout leaves the job running`, job(await pitwall("status", id)).state === "working");
  await sleep(2000);
  const t1 = performance.now();
  const stopped = await pitwall("stop", id);
  check(`${worker}: stop ends the job as canceled`, stopped.code === 0 && job(stopped).state === "canceled", { ms: Math.round(performance.now() - t1), ...(stopped.code === 0 ? brief(job(stopped)) : stopped.err) });
  const again = await pitwall("stop", id);
  check(`${worker}: a second stop changes nothing`, again.code === 0 && job(again).state === "canceled");
  const final = job(await pitwall("status", id));
  check(`${worker}: status still says canceled`, final.state === "canceled", final.state);
  return id;
}

async function waitAndCommit(worker: string) {
  console.log(`\n== ${worker}: run --wait`);
  const t0 = performance.now();
  const done = await pitwall(
    "run", "--wait", "--timeout", "0.001", "--worker", worker, "--dir", app,
    "Create hello.txt containing exactly the word hi. Then commit it with: git add hello.txt && git commit -m 'add hello'. Reply with one short sentence.",
  );
  const snapshot = (done.err.error as { job?: Job } | undefined)?.job;
  check(`${worker}: run --wait times out with a job id`, done.code === 1 && done.err.error?.code === "wait_timeout" && !!snapshot?.job_id, done.err);
  if (!snapshot?.job_id) throw new Error("timeout did not return the job");
  const j = await poll(snapshot.job_id, (j) => !["submitted", "working"].includes(j.state), 5 * MIN);
  console.log(JSON.stringify({ ...j, result: j.result && { ...j.result, diff: `${j.result.diff?.length ?? 0} characters` } }, null, 2));
  check(`${worker}: the timed-out job completes normally`, j.state === "completed", { ms: Math.round(performance.now() - t0), state: j.state });
  check(`${worker}: the result lists hello.txt`, j.result?.files.includes("hello.txt") === true, j.result?.files);
  check(`${worker}: the job ran on its own branch`, j.branch === `pitwall/${j.job_id}`, j.branch);
  let log = "";
  try {
    log = git(app, "log", "--format=%s", `pitwall/${j.job_id}`);
  } catch {}
  check(`${worker}: the worker's commit is on pitwall/<job> in the main repo`, /add hello/.test(log), log.split("\n")[0]);
  return j.job_id;
}

async function usage() {
  console.log("\n== usage");
  const answer = await pitwall("usage");
  const out = answer.out as { workers: { worker: string; limits: { window: string; used_percent?: number }[] }[]; auto: string | null };
  console.log(JSON.stringify(out, null, 2));
  const codex = out.workers.find((w) => w.worker === "codex");
  const claude = out.workers.find((w) => w.worker === "claude");
  if (workers.includes("codex")) check("usage shows a Codex 5-hour used percent", typeof codex?.limits.find((l) => l.window === "5h")?.used_percent === "number", codex?.limits);
  // Each Claude rate limit event names one window, whichever Claude reports, and no used percent.
  if (workers.includes("claude")) check("usage shows a Claude window with a reset time", (claude?.limits.length ?? 0) > 0, claude?.limits);
  check("usage names the worker auto picks", out.auto === "claude" || out.auto === "codex", out.auto);
}

async function restartAndResume(done: Record<string, string>, canceled: Record<string, string>) {
  console.log("\n== restart the daemon, then resume");
  const killed = daemonPid();
  process.kill(killed, "SIGKILL");
  while (isAlive(killed)) await sleep(50);
  check("a killed daemon leaves its socket file behind", existsSync(join(home, "pitwall.sock")));
  const listed = await pitwall("status");
  const jobs = (listed.out as { jobs: Job[] }).jobs ?? [];
  check("the next command starts a new daemon", listed.code === 0 && daemonPid() !== killed, { old: killed, new: daemonPid() });
  for (const [worker, id] of Object.entries(canceled)) {
    check(`${worker}: the canceled job survived the restart`, jobs.find((j) => j.job_id === id)?.state === "canceled");
  }
  for (const [worker, id] of Object.entries(done)) {
    check(`${worker}: the completed job survived the restart`, jobs.find((j) => j.job_id === id)?.state === "completed");
    const t0 = performance.now();
    const resumed = await pitwall("reply", "--wait", id, "Also create bye.txt containing exactly the word bye. Do not commit it. Reply with one short sentence.");
    const j = job(resumed);
    check(`${worker}: reply --wait resumes the session in a new process`, resumed.code === 0 && j.state === "completed", { ms: Math.round(performance.now() - t0), ...(resumed.code === 0 ? brief(j) : resumed.err) });
    check(`${worker}: the resumed turn's files include bye.txt and hello.txt`, ["bye.txt", "hello.txt"].every((f) => j.result?.files.includes(f)), j.result?.files);
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log(`PITWALL_HOME=${home}\nfixtures=${fixtures}\nplain=${plain}`);
  makeFixture();
  const canceled: Record<string, string> = {};
  const done: Record<string, string> = {};
  try {
    const forbidden = await pitwall("allow", "/");
    check("allow refuses /", forbidden.code === 1 && forbidden.err.error?.code === "dir_not_allowed");
    check("allow adds the fixture folder", (await pitwall("allow", fixtures)).code === 0);
    await pitwall("allow", plain);
    await pitwall("allow", fixtures);
    const roots = (await pitwall("roots")).out as { roots: string[] };
    check("roots lists each folder once", roots.roots.length === 2);
    await errors();
    for (const worker of workers) {
      canceled[worker] = await steerAndStop(worker);
      done[worker] = await waitAndCommit(worker);
    }
    await usage();
    await restartAndResume(done, canceled);
    await pitwall("disallow", fixtures);
    await pitwall("disallow", fixtures);
    const refused = await pitwall("run", "x", "--dir", app);
    check("disallow is idempotent and prevents new jobs", refused.code === 1 && refused.err.error?.code === "dir_not_allowed");
  } catch (error) {
    check("the script ran without throwing", false, error instanceof Error ? error.stack : String(error));
  } finally {
    try {
      process.kill(daemonPid(), "SIGTERM");
    } catch {}
    if (values.keep) console.log(`\nkept ${home} and ${fixtures}`);
    else {
      await sleep(500);
      rmSync(home, { recursive: true, force: true });
      rmSync(fixtures, { recursive: true, force: true });
      rmSync(plain, { recursive: true, force: true });
    }
  }
  const failed = checks.filter(([, pass]) => !pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
