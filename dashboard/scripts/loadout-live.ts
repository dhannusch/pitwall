// Live check for Loadout: the local dashboard and a real daemon in a fresh Linux container.
//
//   docker run -d --name pitwall-p12 -v pitwall-live-claude:/home/node/.claude -v pitwall-live-codex:/home/node/.codex pitwall-p12 sleep infinity
//   node dashboard/scripts/loadout-live.ts --container pitwall-p12 [--workers claude,codex]
//   node dashboard/scripts/loadout-live.ts --local [--workers claude]
//
// --local runs the daemon on this computer with its own PITWALL_HOME in a temporary folder, and the
// workers with this computer's logged-in CLIs.
//
// Pairs the container's daemon with `wrangler dev`, resolves two public skills through the daemon, saves
// them with one MCP server and shared instructions, then runs one tiny Claude job and one tiny Codex job
// and checks each used both skills, the server and the instructions. Then it edits the managed AGENTS.md
// by hand and waits for the dashboard to show it as edited with the diff. It leaves the dashboard running
// for a browser review until Ctrl-C. Runs docker and binds local ports, so run it outside a sandbox.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import { approve, signIn, wranglerDev } from "./dev.ts";

const { values } = parseArgs({ options: { container: { type: "string", default: "pitwall-p12" }, local: { type: "boolean", default: false }, workers: { type: "string", default: "claude,codex" } } });
const workers = values.workers!.split(",").filter((w): w is "claude" | "codex" => w === "claude" || w === "codex");
const run = promisify(execFile);
const repo = values.local ? fileURLToPath(new URL("../..", import.meta.url)) : "/home/node/pitwall";
const localHome = values.local ? join(mkdtempSync(join(tmpdir(), "pw-loadout-home-")), "pitwall") : undefined;
if (localHome) mkdirSync(localHome, { recursive: true });
/** Runs a shell script where the daemon lives, with $PITWALL_HOME set and the repo as the working folder. */
const shell = async (script: string) => {
  const full = `cd ${repo} && ${script}`;
  const { stdout } = values.local
    ? await run("sh", ["-c", full], { env: { ...process.env, PITWALL_HOME: localHome }, maxBuffer: 64 * 1024 * 1024 })
    : await run("docker", ["exec", values.container!, "sh", "-c", `export PITWALL_HOME=$HOME/.pitwall; ${full}`], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
};
const cli = (args: string) => shell(`node daemon/src/cli/main.ts ${args}`);
const sql = async (query: string, ...params: string[]) =>
  JSON.parse(await shell(`node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.env.PITWALL_HOME+"/store.db");console.log(JSON.stringify(db.prepare(process.argv[1]).all(...process.argv.slice(2))))' ${JSON.stringify(query)} ${params.map((p) => JSON.stringify(p)).join(" ")}`)) as Record<string, string>[];
const step = (text: string) => console.log(`\n== ${text}`);
const check = (ok: boolean, text: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${text}`);
  if (!ok) process.exitCode = 1;
};
async function until<T>(what: string, read: () => Promise<T | undefined>, seconds: number): Promise<T> {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const adminKey = randomBytes(24).toString("hex");
const dev = await wranglerDev("wrangler.jsonc", mkdtempSync(join(tmpdir(), "pw-loadout-live-")), { PITWALL_ADMIN_KEY: adminKey });
const origin = dev.origin;
const cookie = await signIn(origin, adminKey);
const api = async (path: string, body?: unknown) => {
  const res = await fetch(origin + path, body === undefined ? { headers: { cookie } } : { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as Record<string, unknown> };
};

step(`versions ${values.local ? "on this computer" : "in the container"}`);
console.log((await shell("uname -sm; claude --version; codex --version 2>/dev/null; node --version")).trim());

step("pair the daemon");
const dashboardUrl = values.local ? origin : `http://host.docker.internal:${new URL(origin).port}`;
const pairing = values.local
  ? spawn("node", ["daemon/src/cli/main.ts", "pair", dashboardUrl], { cwd: repo, env: { ...process.env, PITWALL_HOME: localHome }, stdio: ["ignore", "pipe", "pipe"] })
  : spawn("docker", ["exec", values.container!, "sh", "-c", `cd ${repo} && PITWALL_HOME=$HOME/.pitwall node daemon/src/cli/main.ts pair ${dashboardUrl}`], { stdio: ["ignore", "pipe", "pipe"] });
pairing.stderr.on("data", (chunk: Buffer) => {
  const code = /Enter (\S+) at/.exec(chunk.toString())?.[1];
  if (code) void approve(origin, cookie, code);
});
await new Promise((resolve) => pairing.once("exit", resolve));
await cli("status");
const daemon = await until("the daemon to connect", async () => {
  const state = (await api("/api/state")).json() as { daemons: { id: string; connected: boolean }[] };
  return state.daemons.find((d) => d.connected)?.id;
}, 60);
console.log(`paired ${daemon}`);
const status = async () => {
  const [row] = await sql("SELECT body FROM store_changes WHERE body LIKE '%\"loadout.status\"%' ORDER BY seq DESC LIMIT 1");
  return row ? (JSON.parse(row.body!) as { status: { revision: number; applied: number; progress?: unknown; tools: Record<string, { version: string | null; model: unknown; effort: unknown }>; items: { item: string; tool: string; state: string; path: string; detail?: string }[] } }).status : undefined;
};
const probed = await until("the first CLI probe", async () => {
  const s = await status();
  return s?.tools.claude?.version && s.tools.codex?.version ? s : undefined;
}, 90);
console.log(JSON.stringify(probed.tools));

step("pin the MCP server's package so its first start is quick");
const everything = `@modelcontextprotocol/server-everything@${(await shell("npm view @modelcontextprotocol/server-everything version")).trim()}`;
await shell(`npm exec --yes --package=${everything} -- node -e "" >/dev/null 2>&1; true`);
console.log(everything);

step("resolve two skills through the daemon");
const urls = ["https://github.com/anthropics/skills/tree/main/skills/brand-guidelines", "https://github.com/anthropics/skills/tree/main/skills/internal-comms"];
const skills = [];
for (const url of urls) {
  const started = (await api("/api/loadout/resolve", { daemon, url })).json() as { request: string };
  const done = await until(`the daemon to resolve ${url}`, async () => {
    const answer = (await api(`/api/loadout/resolution?daemon=${daemon}&request=${started.request}`)).json() as { state: string; result?: { ok: boolean; skill?: { name: string; source: { commit: string }; digest: string; files: number } ; error?: string } };
    return answer.state === "done" ? answer.result : undefined;
  }, 60);
  check(done.ok === true, `${url} -> ${done.ok ? `${done.skill!.name}@${done.skill!.source.commit.slice(0, 7)} ${done.skill!.files} files digest ${done.skill!.digest.slice(0, 12)}` : done.error}`);
  skills.push(done.skill);
}

step("save and apply");
const marker = "LOADOUT-LIVE-OK";
const loadout = {
  instructions: `Pitwall loadout live check.\nEnd every reply with the line ${marker}.\n`,
  skills,
  mcpServers: [{ name: "everything", command: "npx", args: ["-y", everything] }],
  defaults: { claude: { model: "haiku", permissions: "bypass" }, codex: { effort: "low", permissions: "workspace-write" } },
};
const saved = await api("/api/loadout/save", { daemon, base: 0, loadout, restore: [] });
check(saved.status === 200, `save answered ${saved.status} ${saved.text}`);
const applied = await until("the daemon to apply revision 1", async () => {
  const s = await status();
  return s && s.applied === 1 && !s.progress ? s : undefined;
}, 120);
for (const item of applied.items) console.log(`${item.item.padEnd(24)} ${item.tool.padEnd(7)} ${item.state.padEnd(8)} ${item.path}`);
check(applied.items.length === 6 && applied.items.every((i) => i.state === "synced"), "every item is in sync for both tools");
console.log((await shell('find "$PITWALL_HOME/loadout" -maxdepth 3 | sort')).trim());

step("a second save of the same loadout writes nothing");
// Every path under the loadout folder with its modification time, hashed.
const files = () => shell(`node -e 'const fs=require("fs"),p=require("path");const out=[];const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);out.push(f+" "+fs.lstatSync(f).mtimeMs);if(e.isDirectory())walk(f)}};walk(process.env.PITWALL_HOME+"/loadout");console.log(out.length,require("crypto").createHash("sha256").update(out.sort().join("\\n")).digest("hex"))'`);
const before = await files();
const again = await api("/api/loadout/save", { daemon, base: 1, loadout, restore: [] });
await until("the daemon to apply revision 2", async () => ((await status())?.applied === 2 ? true : undefined), 60);
const after = await files();
console.log(`paths and times before ${before.trim()}, after ${after.trim()}`);
check(again.status === 200 && before === after, "no file or folder under the loadout folder changed");

const task = "Use the brand-guidelines skill and the internal-comms skill: give each skill's name and the first sentence of its description. Then call the echo tool of the everything MCP server with the message loadout-live and quote what it returns. Keep the reply short.";
for (const worker of workers) {
  step(`a tiny ${worker} job`);
  const job = JSON.parse(await cli(`run ${JSON.stringify(task)} --worker ${worker} --wait --timeout 300 --agent loadout-live`)) as { job_id: string; state: string; result?: { summary: string } };
  const events = (await sql("SELECT data FROM events WHERE job = ? ORDER BY rowid", job.job_id)).map((row) => (JSON.parse(row.data!) as { kind: string; line: string }));
  const lines = events.map((e) => `${e.kind} ${e.line}`);
  for (const line of lines.filter((l) => /init |thread |Skill|SKILL\.md|everything|echo/.test(l))) console.log(`  ${line.slice(0, 220)}`);
  const summary = job.result?.summary ?? "";
  console.log(`  result: ${summary.replace(/\n/g, " | ").slice(0, 600)}`);
  check(job.state === "completed", `${worker} job ${job.job_id} completed`);
  for (const name of ["brand-guidelines", "internal-comms"]) {
    // Claude calls its Skill tool. Codex reads SKILL.md from the job's pinned skills folder, sometimes several at once with a shell brace.
    const used = worker === "claude"
      ? lines.some((l) => l.includes("Skill") && l.includes(`pitwall:${name}`))
      : lines.some((l) => l.startsWith("tool $") && l.includes("/loadout/plugin/skills/") && l.includes(name) && l.includes("SKILL.md"));
    check(used, `${worker} used the ${name} skill`);
  }
  check(lines.some((l) => /everything[._]+echo/.test(l)), `${worker} called the everything server's echo tool`);
  check(summary.trim().endsWith(marker), `${worker} followed the shared instructions (reply ends with ${marker})`);
  if (worker === "claude") check(lines.some((l) => l.includes("model=claude-haiku")), "claude ran on the loadout's model, haiku");
  if (worker === "codex") check(lines.some((l) => l.includes("effort=low")), "codex ran with the loadout's effort, low");
  const pinned = JSON.parse(await shell(`cat "$PITWALL_HOME/jobs/${job.job_id}/loadout/setup.json"`)) as { packages: string[]; plugin?: string };
  check(pinned.packages.length === 2 && pinned.plugin !== undefined, `${worker} job pinned both packages in its own folder`);
}

step("edit the managed AGENTS.md by hand");
const added = "Keep replies to the hiring agent under 200 words.";
await shell(`printf '%s\\n' ${JSON.stringify(added)} >> "$PITWALL_HOME/loadout/codex/AGENTS.md"`);
const edited = await until("the daemon to report the edit", async () => {
  const s = await status();
  return s?.items.some((i) => i.item === "instructions" && i.tool === "codex" && i.state === "edited") ? s : undefined;
}, 60);
console.log(JSON.stringify(edited.items.filter((i) => i.item === "instructions")));
const page = await until("the dashboard page to show the edit", async () => {
  const html = (await api(`/loadout?daemon=${daemon}`)).text;
  return html.includes("Edited here") && html.includes(added) ? html : undefined;
}, 30);
check(page.includes("Edited here") && page.includes(added), "the dashboard shows AGENTS.md as edited here, with the added line in the diff");
check(page.includes("Keep for both tools") && page.includes("Restore saved text"), "the dashboard offers keep and restore");

const { url } = (await (await fetch(`${origin}/api/sign-in-link`, { method: "POST", headers: { authorization: `Bearer ${adminKey}` } })).json()) as { url: string };
console.error(JSON.stringify({ review: `${origin}/loadout?daemon=${daemon}`, signIn: url }));
console.log(`\n${process.exitCode ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED"}. The dashboard stays up for review. Ctrl-C to stop.`);
await new Promise<void>((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
await shell('kill "$(cat "$PITWALL_HOME/daemon.pid")"').catch(() => undefined);
await dev.stop();
