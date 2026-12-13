import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { SetupState, SetupStatus, Tool } from "@pitwall/protocol";
import { type Paths } from "./config.ts";
import { call } from "./cli/client.ts";
import { PitwallError, type Request } from "./cli/wire.ts";
import { workerEnv } from "./drivers/env.ts";
import { pairedDashboard } from "./link/db.ts";
import { pair } from "./link/pair.ts";
import { checkTool, type Reading } from "./logins.ts";

const exec = promisify(execFile);
const Tools = ["claude", "codex"] as const;
const JobView = z.object({ job_id: z.string(), requested_by: z.string(), state: z.string(),
  result: z.object({ summary: z.string(), files: z.array(z.string()) }).optional() });
const JobList = z.object({ jobs: z.array(JobView) });
const TEST_TASK = "Reply with exactly PITWALL-READY. Do not use tools, run commands, or write files.";

export const agentSkill = `---
name: pitwall
description: Hire the owner's Claude Code and Codex workers and follow their jobs.
---

# Pitwall

When a Pitwall MCP connector for this installation is available, start jobs with
pitwall_run by default so the owner sees a live job card in chat. Pass a fresh UUID
as request_id for each new job. Reuse it only to retry the same submission.
Pass a short title of 3 to 8 words, such as "Fix flaky login test", so the owner
can scan their job list.
Use the CLI to start jobs only when no connector is available, the connector fails,
or the owner asks. Keep using the CLI for pr, prune, start and autostart.

Each CLI command returns JSON. On failure, inspect error.code.
Start with pitwall usage and pitwall roots. Never add a folder without the owner's approval.
Use pitwall start to bring the daemon online. Check startup with pitwall autostart status.
With the owner's approval, use pitwall autostart install for startup after a restart.
A shell hook runs only when a login or interactive shell starts. The dashboard shows the
computer offline while the daemon is down.

- Hire via CLI when needed: pitwall run "<task>" --title "<3 to 8 words>" --worker auto --dir <approved-repo> --agent <your-id>
- Check: pitwall status <job-id>
- Read questions and notes: pitwall inbox --agent <your-id> --after <cursor>
- Read the conversation: pitwall thread <job-id>
- Answer or steer: pitwall reply <job-id> "<message>" --agent <your-id> --message-id <stable-id>
- Stop: pitwall stop <job-id>
- Open a pull request, only when the owner asks: pitwall pr <job-id>

pitwall run returns immediately by default. If you use --wait --timeout 60,
a wait_timeout leaves the job running.
Never start another job just because a wait timed out. Reply to input-required jobs.
A reply to a completed job resumes its session. Failed or canceled jobs are closed.
Use a stable --message-id for retries of the same reply. Do not repeat an uncertain run.

Omit --dir for scratch work. Repository jobs use separate worktrees; uncommitted changes
in the original repo are not copied. Review the diff and do not merge, push, publish or
deploy without the owner's permission. pitwall pr pushes only the job's committed branch
and is safe to repeat. Workers share the owner's plan limits.

## Wake-up by webhook (default)

Pass your own stable agent ID as agent to pitwall_run, pitwall_inbox, and
pitwall_reply. Use the same agent for status, request_status, thread and stop.
Without agent, connector jobs are attributed to the shared
connector:<grantId> ID. Use the same ID with CLI --agent.

If you can receive webhooks, register a hook on the worker computer with
pitwall hooks set <agent> and --secret-file. For Grok Bot, create a routine
with a webhook trigger to get the URL and signing secret. Keep the secret out
of chat and logs. Save the job ID and end your turn after starting the job. The
webhook wakes you when the worker finishes, asks a question, or leaves a note.
Read the thread or inbox, then reply or summarize for the owner. Poll the inbox
only if you cannot receive webhooks. Avoid keeping a helper waiting on the job.

Only the hiring agent creates jobs. A worker's ask and note tools return to that agent.
Give the owner the job summary and dashboard link. MCP clients may render a job card;
always provide a text and link fallback. Never ask for or read a CLI login token.
`;

/** Dependencies keep recovery tests independent of real accounts and paid model turns. */
export type InitOptions = {
  check?: (tool: "claude" | "codex", signal: AbortSignal) => Promise<Reading>;
  version?: (tool: "claude" | "codex") => Promise<string | null>;
  request?: (request: Request) => Promise<unknown>;
  pairing?: typeof pair;
  paired?: () => { url: string; id: string } | undefined;
  synced?: () => boolean;
  report?: (text: string) => void;
  timeoutMs?: number;
};

/** Confirms the durable store feed reached the dashboard, without reading its credential. */
function dashboardSynced(paths: Paths): boolean {
  if (!existsSync(paths.store) || !existsSync(join(paths.home, "link.db"))) return false;
  const store = new DatabaseSync(paths.store, { readOnly: true });
  const link = new DatabaseSync(join(paths.home, "link.db"), { readOnly: true });
  try {
    const source = z.object({ value: z.string() }).parse(store.prepare("SELECT value FROM store_meta WHERE key = 'id'").get()).value;
    const last = z.object({ seq: z.number() }).parse(store.prepare("SELECT coalesce(max(seq), 0) AS seq FROM store_changes").get()).seq;
    const cursor = z.object({ cursor: z.number() }).optional().parse(link.prepare("SELECT cursor FROM link_source_cursor WHERE source = ?").get(source))?.cursor ?? -1;
    const pending = z.object({ count: z.number() }).parse(link.prepare("SELECT count(*) AS count FROM link_outbox").get()).count;
    return cursor >= last && pending === 0;
  } finally { store.close(); link.close(); }
}

export async function initialize(paths: Paths, dashboardUrl: string, worker: "auto" | "claude" | "codex", options: InitOptions = {}) {
  const report = options.report ?? ((text: string) => process.stderr.write(`${text}\n`));
  const request = options.request ?? (async (request: Request) => {
    const response = await call(paths, request);
    if (!response.ok) throw new PitwallError(response.error.code, response.error.message);
    return response.result;
  });
  const version = options.version ?? (async (tool: "claude" | "codex") => {
    try {
      const { stdout } = await exec(tool, ["--version"], { timeout: 10000, env: workerEnv(process.env, []) });
      return /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? null;
    } catch { return null; }
  });
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const statePath = join(paths.home, "setup.db");
  const db = new DatabaseSync(statePath);
  chmodSync(statePath, 0o600);
  const lock = new DatabaseSync(join(paths.home, "setup.lock"));
  try {
    // Process death releases this setup lease automatically.
    try { lock.exec("BEGIN EXCLUSIVE"); }
    catch { throw new PitwallError("bad_config", "Setup is already running for this PITWALL_HOME."); }
    db.exec("CREATE TABLE IF NOT EXISTS setup (id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT NOT NULL, data TEXT NOT NULL) STRICT");
    const saved = z.object({ origin: z.string(), data: z.string() }).optional().parse(db.prepare("SELECT origin, data FROM setup WHERE id=1").get());
    if (saved && saved.origin !== dashboardUrl) throw new PitwallError("bad_config", "This setup belongs to another dashboard. Use a separate PITWALL_HOME to pair another installation.");
    let state = saved ? SetupState.parse(JSON.parse(saved.data)) : SetupState.parse({ agent: randomUUID(), stage: "check-tools" });
    // Each checkpoint commits independently while the separate lease remains held.
    const save = (stage: typeof state.stage) => {
      state = { ...state, stage };
      db.prepare("INSERT INTO setup(id, origin, data) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(dashboardUrl, JSON.stringify(state));
    };
    save(state.stage);
    {
      const tools = await Promise.all(Tools.map(async tool => {
        const installed = await version(tool);
        return { tool, version: installed, login: installed ? await (options.check ?? checkTool)(tool, AbortSignal.timeout(25000)) : "absent" as Reading };
      }));
      const usable = tools.filter(tool => tool.version && ["present", "valid"].includes(tool.login));
      const installed = tools.filter(tool => tool.version);
      const selected = worker === "auto"
        ? usable.find(t => t.tool === state.worker) ?? usable[0] ?? installed.find(t => t.tool === state.worker) ?? installed[0]
        : installed.find(t => t.tool === worker);
      if (!selected) return { status: "needs-login", tools, next: "Install the selected worker through its vendor's instructions, then run init again. Pitwall never needs its token." };
      if (state.worker && state.worker !== selected.tool && state.job) throw new PitwallError("bad_config", "Setup already has a test job for another worker. Follow that job instead of starting another.");
      state.worker = selected.tool;
      save("pair");
      const paired = options.paired ?? (() => existsSync(join(paths.home, "link.db")) ? pairedDashboard(paths.home) : undefined);
      let identity = paired();
      if (identity && identity.url !== dashboardUrl) throw new PitwallError("bad_config", "This computer is paired to another dashboard. Use a separate PITWALL_HOME.");
      if (!identity) {
        report("Approve this computer on your Pitwall dashboard.");
        const id = await (options.pairing ?? pair)({ home: paths.home, dashboardUrl,
          showCode: (code, url) => report(`Enter ${code} at ${url} to pair this computer.`) });
        identity = { url: dashboardUrl, id };
      }
      if (!["present", "valid"].includes(selected.login)) {
        // Pairing first makes the existing phone sign-in flow available on a fresh computer.
        await request({ op: "usage" });
        return { status: "needs-login", tools, daemon_id: identity.id, dashboard_url: dashboardUrl,
          next: `${dashboardUrl}/logins?daemon=${encodeURIComponent(identity.id)}` };
      }
      save("loadout");
      report("Checking the saved Loadout. Existing CLI settings stay unchanged.");
      const setup = SetupStatus.parse(await request({ op: "setup-status" }));
      if (setup.loadout.error || setup.loadout.applied < setup.loadout.revision || setup.loadout.items.some(item => item.state !== "synced")) {
        return { status: "needs-loadout-review", tools, next: `${dashboardUrl}/loadout`, loadout: setup.loadout };
      }
      save("test");
      const agent = `pitwall-init-${state.agent}`;
      const previous = JobList.parse(await request({ op: "status" })).jobs.filter(job => job.requested_by === agent);
      if (previous.length > 1) throw new PitwallError("bad_config", "Multiple setup jobs exist. Review them before continuing.");
      let job = previous[0];
      if (state.job && !job) throw new PitwallError("bad_config", "The recorded setup job is missing. It will not be repeated automatically.");
      if (!job) {
        report("Running one tiny scratch test. It will not edit files.");
        job = JobView.parse(await request({ op: "run", task: TEST_TASK, worker: selected.tool, agent, wait: false }));
      }
      state.job = job.job_id;
      save("test");
      const until = Date.now() + (options.timeoutMs ?? 60000);
      while (["submitted", "working"].includes(job.state) && Date.now() < until) {
        await sleep(250);
        job = JobView.parse(await request({ op: "status", job: job.job_id }));
      }
      const jobUrl = `${dashboardUrl}/job?daemon=${encodeURIComponent(identity.id)}&job=${encodeURIComponent(job.job_id)}`;
      if (job.state !== "completed" || job.result?.summary.trim() !== "PITWALL-READY" || job.result.files.length) {
        return { status: ["submitted", "working"].includes(job.state) ? "test-running" : "test-needs-review", job: job.job_id, job_url: jobUrl,
          next: "Follow the existing test job. Run init again to resume setup; it will not start another test." };
      }
      const synced = options.synced ?? (() => dashboardSynced(paths));
      const syncUntil = Date.now() + (options.timeoutMs ?? 20000);
      while (!synced() && Date.now() < syncUntil) await sleep(250);
      if (!synced()) return { status: "waiting-for-dashboard", job: job.job_id, job_url: jobUrl, next: "The test completed locally. Reconnect the daemon and run init again; the test will not be repeated." };
      save("skill");
      const skillDir = join(paths.home, "skills", "pitwall");
      mkdirSync(skillDir, { recursive: true, mode: 0o700 });
      const skillPath = join(skillDir, "SKILL.md");
      try { writeFileSync(skillPath, agentSkill, { flag: "wx", mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (readFileSync(skillPath, "utf8") !== agentSkill) return { status: "needs-skill-review", skill: skillPath, next: "The existing skill differs. Review it before replacing it. The test will not be repeated." };
      }
      save("ready");
      return { status: "ready", tools, worker: selected.tool, daemon_id: identity.id, dashboard_url: dashboardUrl, job: job.job_id, job_url: jobUrl, skill: skillPath,
        next: "Have the hiring agent read the Pitwall skill. Connect the bot platform to the dashboard's /mcp endpoint and use pitwall_run by default. Add project folders only with the owner's approval." };
    }
  } finally { lock.close(); db.close(); }
}
