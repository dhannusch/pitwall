import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Driver, DriverEvent, DriverStart } from "./drivers/driver.ts";
import { Jobs, type Tool } from "./jobs.ts";
import { pitwallPaths } from "./config.ts";
import { Roots } from "./roots.ts";
import { answer } from "./daemon.ts";
import { jobView } from "./cli/views.ts";
import { defaultTitle, githubRepo, publishJob, type PublishDeps } from "./publish.ts";
import { Store } from "./store/store.ts";

// Every push goes to a local bare repo through origin's pushurl, and gh is a fake script on PATH.
// origin's fetch URL uses the reserved .invalid domain, so nothing here can reach GitHub.

class FakeDriver implements Driver {
  readonly #out = new Readable({ objectMode: true, read() {} });
  readonly events: AsyncIterable<DriverEvent> = this.#out;
  readonly tool: Tool;
  sessionId: string | undefined;
  closed = false;
  constructor(tool: Tool) { this.tool = tool; }
  async start(input: DriverStart) { this.sessionId = input.sessionId ?? "session-1"; }
  async send() {}
  async interrupt() { this.emit({ type: "turn-end", outcome: "canceled", text: "" }); }
  async close() { if (!this.closed) { this.closed = true; this.#out.push(null); } }
  emit(event: DriverEvent) { if (!this.closed) this.#out.push(event); }
}

// A fake gh. It keeps its pull requests in $FAKE_GH/prs.json, logs each call to calls.jsonl,
// and checks that the head branch really reached origin before it opens a pull request.
const fakeGh = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), { execFileSync } = require("node:child_process");
const state = process.env.FAKE_GH, args = process.argv.slice(2);
fs.appendFileSync(path.join(state, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd(), leaked: Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE)/.test(k)) }) + "\\n");
const flag = (name) => { const eq = args.find((a) => a.startsWith("--" + name + "=")); if (eq) return eq.slice(name.length + 3); const i = args.indexOf("--" + name); return i < 0 ? undefined : args[i + 1]; };
const prsFile = path.join(state, "prs.json");
const prs = fs.existsSync(prsFile) ? JSON.parse(fs.readFileSync(prsFile, "utf8")) : [];
const [a, b] = args;
if (a === "--version") { console.log("gh version 2.99.0 (fake)"); process.exit(0); }
if (a === "auth" && b === "status") process.exit(fs.existsSync(path.join(state, "signed-out")) ? 1 : 0);
if (a === "repo" && b === "view") { console.log(JSON.stringify({ defaultBranchRef: { name: "trunk" } })); process.exit(0); }
if (a === "pr" && b === "list") { console.log(JSON.stringify(prs.filter((p) => p.head === flag("head")).map(({ url, number }) => ({ url, number })))); process.exit(0); }
if (a === "pr" && b === "create") {
  if (fs.existsSync(path.join(state, "create-fails"))) { console.error("HTTP 422 token ghp_SECRETSECRET"); process.exit(1); }
  const head = flag("head");
  execFileSync("git", ["--git-dir", process.env.FAKE_ORIGIN, "rev-parse", "--verify", "refs/heads/" + head], { stdio: "ignore" });
  const number = prs.length + 1, url = "https://github.invalid/owner/app/pull/" + number;
  prs.push({ head, url, number, base: flag("base"), title: flag("title"), body: flag("body"), draft: args.includes("--draft") });
  fs.writeFileSync(prsFile, JSON.stringify(prs));
  console.log("Creating pull request for " + head + "\\n\\n" + url);
  process.exit(0);
}
console.error("fake gh: unexpected " + args.join(" ")); process.exit(9);
`;

let root: string;
let repo: string;
let origin: string;
let ghState: string;
let store: Store;
let drivers: FakeDriver[];
let jobs: Jobs;
let deps: PublishDeps;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe", encoding: "utf8" });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pitwall-publish-")));
  repo = join(root, "repos", "app");
  origin = join(root, "origin.git");
  ghState = join(root, "gh");
  const bin = join(root, "bin");
  for (const dir of [repo, ghState, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, "gh"), fakeGh);
  chmodSync(join(bin, "gh"), 0o755);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  writeFileSync(join(repo, "README.md"), "# app\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  git(repo, "remote", "add", "origin", "https://github.invalid/owner/app.git");
  git(repo, "config", "remote.origin.pushurl", origin);
  git(repo, "push", "-q", "origin", "main");
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  store = Store.open(join(root, "store.db"));
  drivers = [];
  jobs = new Jobs({
    store, jobsDir: join(root, "jobs"), config: () => ({ roots: [join(root, "repos")] }), idleCloseMs: 50,
    drivers: (tool) => { const driver = new FakeDriver(tool); drivers.push(driver); return driver; },
  });
  jobs.reconcile();
  deps = { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_GH: ghState, FAKE_ORIGIN: origin, ANTHROPIC_API_KEY: "not-for-gh", CLAUDECODE: "1" } };
});

afterEach(async () => {
  for (const driver of drivers) await driver.close();
  await sleep(20);
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) { if (ok()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
}

/** Starts a job, optionally commits a file on its branch, and ends its turn. */
async function finishedJob({ commit = true, scratch = false, task = "Add a greeting\nMore detail here." } = {}) {
  const job = await jobs.run({ op: "run", task, worker: "codex", dir: scratch ? undefined : repo, agent: "grok", wait: false });
  await until(() => jobs.get(job.id).state === "working", "working");
  if (commit) {
    writeFileSync(join(job.dir, "hello.txt"), "hi\n");
    git(job.dir, "add", "hello.txt");
    git(job.dir, "commit", "-qm", "add hello");
  }
  drivers.at(-1)!.emit({ type: "turn-end", outcome: "completed", text: "Added hello.txt." });
  await until(() => jobs.get(job.id).state === "completed", "completed");
  return jobs.get(job.id);
}

const calls = (): { args: string[]; cwd: string; leaked: string[] }[] =>
  existsSync(join(ghState, "calls.jsonl")) ? readFileSync(join(ghState, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const prs = (): Record<string, unknown>[] => (existsSync(join(ghState, "prs.json")) ? JSON.parse(readFileSync(join(ghState, "prs.json"), "utf8")) : []);
const onOrigin = (branch: string) => { try { return git(origin, "rev-parse", "--verify", `refs/heads/${branch}`).trim(); } catch { return undefined; } };
const code = (promise: Promise<unknown>) => promise.then(() => "ok", (error: { code?: string }) => error.code);

describe("publishJob", () => {
  it("pushes the job's branch, opens a pull request and records it on the job", async () => {
    const job = await finishedJob();
    const result = await publishJob(jobs, job.id, {}, deps);
    const branch = `pitwall/${job.id}`;
    expect(result).toEqual({ job_id: job.id, branch, base: "main", pr_url: "https://github.invalid/owner/app/pull/1", pr_number: 1, created: true, pushed: true, warnings: [] });
    expect(onOrigin(branch)).toBe(git(repo, "rev-parse", branch).trim());
    expect(onOrigin("main")).toBe(git(repo, "rev-parse", "main").trim());
    expect(prs()).toEqual([expect.objectContaining({ head: branch, base: "main", title: "Add a greeting", body: `Added hello.txt.\n\nOpened by Pitwall from job ${job.id}.`, draft: false })]);
    // gh runs in the main repo, never in the worker's folder, and without agent variables.
    expect(new Set(calls().map((c) => realpathSync(c.cwd)))).toEqual(new Set([repo]));
    expect(calls().flatMap((c) => c.leaked)).toEqual([]);
    expect(jobs.get(job.id).pr).toEqual({ url: "https://github.invalid/owner/app/pull/1", number: 1 });
    expect(jobView(jobs.get(job.id), { diff: false }).pr).toEqual({ url: "https://github.invalid/owner/app/pull/1", number: 1 });
  });

  it("returns the open pull request when run again, and pushes new commits to it", async () => {
    const job = await finishedJob();
    const first = await publishJob(jobs, job.id, {}, deps);
    writeFileSync(join(job.dir, "more.txt"), "more\n");
    git(job.dir, "add", "more.txt");
    git(job.dir, "commit", "-qm", "more");
    const second = await publishJob(jobs, job.id, { title: "ignored" }, deps);
    expect(second).toEqual({ ...first, created: false });
    expect(prs()).toHaveLength(1);
    expect(onOrigin(`pitwall/${job.id}`)).toBe(git(job.dir, "rev-parse", "HEAD").trim());
    const [a, b] = await Promise.all([publishJob(jobs, job.id, {}, deps), publishJob(jobs, job.id, {}, deps)]);
    expect(a.pr_url).toBe(first.pr_url);
    expect(b.pr_url).toBe(first.pr_url);
    expect(prs()).toHaveLength(1);
  });

  it("takes a title, body, base and draft, and warns about uncommitted changes", async () => {
    const job = await finishedJob();
    git(repo, "branch", "develop");
    git(repo, "push", "-q", "origin", "develop");
    writeFileSync(join(job.dir, "draft.txt"), "not committed\n");
    const result = await publishJob(jobs, job.id, { title: "My  title", body: "Body text", base: "develop", draft: true }, deps);
    expect(result).toMatchObject({ base: "develop", warnings: [{ code: "uncommitted", message: expect.stringContaining("not pushed") }] });
    expect(prs()[0]).toMatchObject({ base: "develop", title: "My title", body: "Body text", draft: true });
    expect(git(origin, "ls-tree", "--name-only", `pitwall/${job.id}`).split("\n")).not.toContain("draft.txt");
  });

  it("asks gh for the default branch when origin/HEAD is not known", async () => {
    git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    const job = await finishedJob();
    git(repo, "branch", "trunk");
    git(repo, "push", "-q", "origin", "trunk");
    expect((await publishJob(jobs, job.id, {}, deps)).base).toBe("trunk");
    expect(calls().some((c) => c.args[0] === "repo" && c.args[1] === "view")).toBe(true);
  });

  it("refuses a branch with no commits beyond its start, a scratch job and a running job", async () => {
    const empty = await finishedJob({ commit: false });
    writeFileSync(join(empty.dir, "loose.txt"), "x\n");
    await expect(publishJob(jobs, empty.id, {}, deps)).rejects.toMatchObject({ code: "no_commits", message: expect.stringContaining("not committed") });
    expect(onOrigin(`pitwall/${empty.id}`)).toBeUndefined();

    const scratch = await finishedJob({ scratch: true });
    expect(await code(publishJob(jobs, scratch.id, {}, deps))).toBe("no_branch");

    const running = await jobs.run({ op: "run", task: "x", worker: "codex", dir: repo, agent: "grok", wait: false });
    await until(() => jobs.get(running.id).state === "working", "working");
    expect(await code(publishJob(jobs, running.id, {}, deps))).toBe("job_running");
    expect(await code(publishJob(jobs, "job-00000000", {}, deps))).toBe("job_not_found");
    expect(await code(publishJob(jobs, empty.id, { base: "-x" }, deps))).toBe("bad_args");
    expect(calls()).toEqual([]);
  });

  it("refuses without gh, signed out of gh, or without origin, before pushing anything", async () => {
    const job = await finishedJob();
    const branch = `pitwall/${job.id}`;
    expect(await code(publishJob(jobs, job.id, {}, { ...deps, gh: join(root, "missing", "gh") }))).toBe("gh_missing");
    writeFileSync(join(ghState, "signed-out"), "");
    await expect(publishJob(jobs, job.id, {}, deps)).rejects.toMatchObject({ code: "gh_signed_out", message: expect.stringContaining("github.invalid") });
    rmSync(join(ghState, "signed-out"));
    git(repo, "remote", "rename", "origin", "upstream");
    expect(await code(publishJob(jobs, job.id, {}, deps))).toBe("no_remote");
    git(repo, "remote", "rename", "upstream", "origin");
    git(repo, "remote", "set-url", "origin", join(root, "not-github"));
    expect(await code(publishJob(jobs, job.id, {}, deps))).toBe("no_remote");
    expect(onOrigin(branch)).toBeUndefined();
    expect(prs()).toEqual([]);
  });

  it("never forces a push that origin refuses, and opens no pull request", async () => {
    const job = await finishedJob();
    const branch = `pitwall/${job.id}`;
    // Someone else pushed different work to the same branch name.
    git(repo, "push", "-q", "origin", `main:refs/heads/${branch}`);
    const other = join(root, "other");
    git(root, "clone", "-q", origin, other);
    git(other, "checkout", "-q", branch);
    writeFileSync(join(other, "theirs.txt"), "theirs\n");
    git(other, "add", ".");
    git(other, "commit", "-qm", "theirs");
    git(other, "push", "-q", "origin", branch);
    const theirs = onOrigin(branch);
    await expect(publishJob(jobs, job.id, {}, deps)).rejects.toMatchObject({ code: "push_failed", message: expect.stringContaining("never force-pushes") });
    expect(onOrigin(branch)).toBe(theirs);
    expect(prs()).toEqual([]);
    expect(jobs.get(job.id).pr).toBeUndefined();
  });

  it("reports a failed pull request with a fixed message that never quotes gh", async () => {
    const job = await finishedJob();
    writeFileSync(join(ghState, "create-fails"), "");
    const error = await publishJob(jobs, job.id, {}, deps).catch((e: Error & { code: string }) => e);
    expect(error).toMatchObject({ code: "pr_failed" });
    expect(String((error as Error).message)).not.toContain("ghp_");
    expect(jobs.get(job.id).pr).toBeUndefined();
  });

  it("answers the pr request through the daemon with stable error codes", async () => {
    const scratch = await finishedJob({ scratch: true });
    const roots = new Roots(pitwallPaths({ PITWALL_HOME: root }), store);
    const request = (body: unknown) => answer(jobs, JSON.stringify(body), new AbortController().signal, () => {}, roots);
    // The daemon path uses process.env, so point it at the fake gh too.
    const path = process.env.PATH;
    process.env.PATH = deps.env!.PATH;
    try {
      expect(await request({ op: "pr", job: scratch.id, draft: false })).toMatchObject({ ok: false, error: { code: "no_branch" } });
      expect(await request({ op: "pr", job: scratch.id, draft: false, base: "--upload-pack=x" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    } finally {
      process.env.PATH = path;
    }
    expect(calls()).toEqual([]);
  });
});

describe("helpers", () => {
  it("reads host, owner and repo from GitHub remote URLs and drops credentials", () => {
    expect(githubRepo("https://github.com/o/r.git")).toBe("github.com/o/r");
    expect(githubRepo("https://user:secret@github.com/o/r")).toBe("github.com/o/r");
    expect(githubRepo("git@github.com:o/r.git")).toBe("github.com/o/r");
    expect(githubRepo("ssh://git@ghe.example/o/r.git")).toBe("ghe.example/o/r");
    expect(githubRepo("/srv/repos/r.git")).toBeUndefined();
    expect(githubRepo("file:///srv/r.git")).toBeUndefined();
  });

  it("makes a title from the task's first line", () => {
    expect(defaultTitle("\n  Fix   the bug  \nsecond line")).toBe("Fix the bug");
    const long = defaultTitle("x".repeat(100));
    expect(long).toHaveLength(72);
    expect(long.endsWith("...")).toBe(true);
  });
});
