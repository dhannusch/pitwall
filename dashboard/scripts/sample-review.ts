import { ownerLink, privateLinkFile } from './dev.ts';
// Runs the real dashboard locally with sample data for browser review. No CLI runs and nothing is deployed.
// One paired computer streams sample jobs, a thread and a transcript, and answers Loadout saves.
// A second paired computer stays offline.
// It also reports tool updates: Claude Code can update from npm, and Codex needs a manual Homebrew upgrade.
// Set PITWALL_SAMPLE_UPDATE=fail to make the Claude Code update fail. Send SIGUSR1 to drop Studio Mac's link,
// and SIGUSR1 again to reconnect it, to see the page go offline and recover.
// Usage: node dashboard/scripts/sample-review.ts. It writes a one-time sign-in link to a private file,
// prints that file's path, then runs until Ctrl-C.
// With --fixed-clock, the Worker and the sample data share one frozen time, so captures never change.
// The README screenshot script (screenshots.ts) runs it that way.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { ItemState, Loadout, LoadoutSkill } from "@pitwall/protocol";
import { approve, signIn, wranglerDev } from "./dev.ts";
import { fileURLToPath } from "node:url";
import { SCREENSHOT_NOW } from "./screenshots/clock.ts";

const fixedClock = process.argv.includes("--fixed-clock");
const now = fixedClock ? SCREENSHOT_NOW : Date.now();
const adminKey = randomBytes(24).toString("hex");
const entry = fixedClock ? fileURLToPath(new URL("./screenshots/worker.ts", import.meta.url)) : undefined;
const dev = await wranglerDev("wrangler.jsonc", mkdtempSync(join(tmpdir(), "pw-sample-")), { PITWALL_ADMIN_KEY: adminKey }, entry);
const origin = dev.origin;
const cookie = await signIn(origin, adminKey);
const post = (path: string, body: unknown) => fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function pairComputer(name: string): Promise<{ daemonId: string; key: string }> {
  const { code, claim } = await (await post("/pair/start", { name })).json() as { code: string; claim: string };
  await approve(origin, cookie, code);
  return await (await post("/pair/claim", { claim })).json() as { daemonId: string; key: string };
}

const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const workers = [
  { id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [{ window: "5h", status: "allowed", resetsAt: inMinutes(133) }, { window: "week", status: "allowed_warning", resetsAt: inMinutes(4 * 1440 + 300) }] },
  { id: "codex", tool: "codex", plan: "Pro", login: "ok", limits: [{ window: "5h", usedPercent: 38, resetsAt: inMinutes(95) }, { window: "week", usedPercent: 71, resetsAt: inMinutes(2 * 1440 + 60) }] },
];
// Long prompts the way hiring agents write them, to review titles and the collapsed Prompt section.
const webhookTask = `Add retries to webhook delivery in \`bridge/webhook.ts\`. Today a single failed POST drops the notice, so the hiring bot never wakes up.

Requirements:
1. Retry up to three times with exponential backoff, capped at 30 seconds.
2. Treat these responses as final:
   - 2xx: delivered
   - 410: the hook is gone, so stop retrying it
3. Keep delivery idempotent. Reuse the notice \`id\` as \`X-Pitwall-Id\`.

\`\`\`ts
await deliver(notice, { attempts: 3, maxDelayMs: 30_000 });
\`\`\`

Run \`npm test -- bridge\` before you finish. Do not push. Report what changed and how you checked it. Treat <script>alert(1)</script> in payloads as text.`;
const exportTask = "Build the daily usage export for the ledger app: one row per worker per day with tokens, cost and the plan window. Read ledger/usage.ts first. Ask before choosing a file format.\n\nKeep the export under 200 lines.";
const jobs = [
  { id: "job-188", requestedBy: "grok", worker: "claude", title: "Retry webhook delivery", task: webhookTask, dir: "/Users/owner/code/pitwall", state: "working", sessionId: "3d7429be-3d9f-4e78-8c9b-dbed317460f4" },
  { id: "job-187", requestedBy: "grok", worker: "codex", generatedTitle: "Daily usage export", task: exportTask, dir: "/Users/owner/code/ledger", state: "input-required" },
  { id: "job-190", requestedBy: "grok", worker: "codex", title: "Restore activity replay", task: "Recover replay after a reconnect", dir: "/Users/owner/code/pitwall", state: "submitted" },
  { id: "job-185", requestedBy: "grok", worker: "claude", task: "Fix the flaky clock test", dir: "/Users/owner/code/pitwall", state: "completed",
    result: { summary: "Replaced the wall clock with an injected clock. `npm test` passes 20 times in a row.", files: ["daemon/src/clock.ts", "daemon/test/clock.test.ts"], branch: "fix/flaky-clock",
      diff: "--- a/daemon/src/clock.ts\n+++ b/daemon/src/clock.ts\n@@ -1,3 +1,5 @@\n-export const now = () => Date.now();\n+export type Clock = () => number;\n+export const systemClock: Clock = () => Date.now();\n" } },
  { id: "job-184", requestedBy: "grok", worker: "codex", task: "Upgrade the Workers types package", dir: "/Users/owner/code/pitwall", state: "failed", result: { summary: "Typecheck failed after the upgrade. Two Durable Object signatures changed.", files: [] } },
  { id: "job-183", requestedBy: "grok", worker: "claude", task: "Draft release notes for 0.4", dir: "/Users/owner/code/pitwall", state: "canceled" },
];
const events = [
  ["job-188", 6, "message", "Reading the webhook sender and its tests."], ["job-188", 4, "tool", "Run `npm test -- bridge`"], ["job-188", 2, "file", "Edited `bridge/webhook.ts`"], ["job-188", 0.2, "tool", "Run `npm test -- bridge`"],
  ["job-187", 9, "tool", "Read `ledger/usage.ts`"], ["job-187", 4, "message", "Asked the hiring agent: CSV or JSON?"],
  ["job-185", 40, "tool", "Run `npm test -- clock`"], ["job-185", 31, "file", "Edited `daemon/src/clock.ts`"], ["job-185", 30, "message", "Done. Tests pass."],
  ["job-184", 60, "tool", "Run `npm install @cloudflare/workers-types@latest`"], ["job-184", 58, "tool", "Run `npm run typecheck`"],
  ["job-183", 90, "message", "Collecting merged changes since 0.3."],
] as const;
const messages = [
  { id: "m1", job: "job-188", from: { agent: "grok" }, kind: "steer", body: "Keep the retry count at three. Back off up to 30 seconds.", at: at(5) },
  { id: "m2", job: "job-188", from: { worker: "job-188" }, kind: "question", body: "Should a 410 from the hook stop retries for that hook?", at: at(3) },
  { id: "m3", job: "job-188", from: { agent: "grok" }, kind: "answer", body: "Yes. Treat 410 as gone and stop.", at: at(2.5) },
  { id: "m4", job: "job-188", from: { worker: "job-188" }, kind: "note", body: "Added a test for the 410 case in `bridge/webhook.test.ts`.", at: at(1) },
  { id: "m5", job: "job-187", from: { worker: "job-187" }, kind: "question", body: "Should the export be CSV or JSON?", at: at(4) },
  { id: "m6", job: "job-185", from: { worker: "job-185" }, kind: "result", body: "Replaced the wall clock with an injected clock.", at: at(30) },
];
const transcript = "user: Add retries to webhook delivery in bridge/webhook.ts\n\nassistant: I'll read the sender first.\n\ntool: npm test -- bridge\n  PASS bridge/webhook.test.ts (12 tests)\n\nassistant: Added exponential backoff with three attempts. A 410 response stops retries for that hook.\n";

// Studio Mac's saved loadout. The fake daemon below reports Codex's AGENTS.md as edited by hand
// (one added line) and the second skill as missing on Codex, then converges like the real one.
const instructions = [
  "Write clear code that a reviewer can follow.",
  "Read the project's AGENTS.md before changing anything.",
  "Run the checks the project names before you finish.",
  "Keep each commit to one change.",
  "Never push or deploy without the owner's yes.",
  "Say what changed and how you checked it.",
].join("\n");
const handEdited = instructions.replace("finish.\n", "finish.\nKeep replies to the hiring agent under 200 words.\n");
const hex = (text: string, algorithm = "sha256") => createHash(algorithm).update(text).digest("hex");
const sampleSkill = (repo: string, path: string, description: string, files: number, bytes: number): LoadoutSkill => ({
  name: path.split("/").at(-1)!, description, files, bytes, digest: hex(repo + path), source: { repo, path, commit: hex(repo + path, "sha1") },
});
const loadout: Omit<Loadout, "revision"> = {
  instructions,
  skills: [
    sampleSkill("anthropics/skills", "skills/pdf", "Reads, fills and merges PDF files.", 6, 18_432),
    sampleSkill("anthropics/skills", "skills/webapp-testing", "Checks a local web app in a real browser.", 4, 9_216),
  ],
  mcpServers: [{ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"] }],
  defaults: { claude: { model: "opus", permissions: "bypass" }, codex: { permissions: "workspace-write" } },
};
const efforts = { claude: ["low", "medium", "high", "max"], codex: ["low", "medium", "high", "xhigh"] };
const probes = {
  claude: { version: "2.1.104", model: { value: "Sonnet 4.6", from: "Claude Code default" }, effort: { value: "High", from: "Claude Code default" },
    models: [{ id: "default", label: "Sonnet 4.6", efforts: efforts.claude }, { id: "opus", label: "Opus 4.6", efforts: efforts.claude }, { id: "haiku", label: "Haiku 4.5", efforts: efforts.claude }] },
  codex: { version: "0.172.0", model: { value: "gpt-6.1-sol", from: "~/.codex/config.toml" }, effort: { value: "Medium", from: "~/.codex/config.toml" },
    models: [{ id: "gpt-6.2-sol", label: "gpt-6.2-sol", efforts: efforts.codex }, { id: "gpt-6.1-sol", label: "gpt-6.1-sol", efforts: efforts.codex }] },
};
const describedSkills: Record<string, string> = { "release-checks": "Checks a release before handing it over.", docx: "Reads and writes Word documents." };

type OnDisk = { state: ItemState; path: string; version: string; text?: string };
const tools = ["claude", "codex"] as const;
const instructionPaths = { claude: "~/.pitwall/loadout/claude/CLAUDE.md", codex: "~/.pitwall/loadout/codex/AGENTS.md" };
const packagePath = (skill: LoadoutSkill) => "commit" in skill.source
  ? `~/.pitwall/loadout/skills/${skill.name}-${skill.source.commit.slice(0, 7)}-${skill.digest.slice(0, 8)}`
  : `~/.pitwall/loadout/skills/${skill.name}-authored-${skill.digest}`;

/** Answers loadout.apply and loadout.resolve the way the daemon does, without touching any file. */
function fakeLoadoutDaemon(send: (frame: Record<string, unknown>) => void) {
  let revision = 0, applied = 0, progress: { done: number; total: number } | undefined;
  let disk = new Map<string, OnDisk>();
  const claudeUpdate = { current: "2.1.332", latest: "2.1.346", method: "npm", command: "npm install -g @anthropic-ai/claude-code@2.1.346", canUpdate: true };
  const updates: { automatic: boolean; tools: Record<string, Record<string, unknown>> } = { automatic: false, tools: {
    claude: { state: "available", ...claudeUpdate },
    codex: { state: "available", current: "0.172.0", latest: "0.174.0", method: "homebrew", command: "brew upgrade --cask codex", canUpdate: false },
  } };
  const report = () => send({ type: "loadout.status", status: {
    revision, applied, progress, checkedAt: new Date(fixedClock ? now : Date.now()).toISOString(), tools: probes, toolUpdates: updates,
    items: [...disk].map(([key, file]) => {
      const [item, tool] = key.split("|");
      return { item, tool, state: file.state, path: file.path, ...(file.text === undefined ? {} : { text: file.text }) };
    }),
  } });
  return {
    apply(next: Loadout, restore: string[]) {
      if (next.revision <= revision) return report();
      revision = next.revision;
      const wanted = new Map<string, Omit<OnDisk, "state">>();
      for (const tool of tools) {
        if (next.instructions) wanted.set(`instructions|${tool}`, { path: instructionPaths[tool], version: hex(next.instructions) });
        for (const skill of next.skills) wanted.set(`skill:${skill.name}|${tool}`, { path: packagePath(skill), version: skill.digest });
      }
      if (applied === 0) {
        disk = new Map([...wanted].map(([key, file]) => [key, { ...file, state: "synced" as ItemState }]));
        disk.set("instructions|codex", { ...wanted.get("instructions|codex")!, state: "edited", text: handEdited });
        disk.set(`skill:${next.skills[1]!.name}|codex`, { ...wanted.get(`skill:${next.skills[1]!.name}|codex`)!, state: "missing" });
        applied = revision;
        return report();
      }
      const work: string[] = [];
      disk = new Map([...wanted].map(([key, want]) => {
        const have = disk.get(key);
        const item = key.split("|")[0]!;
        const kept = item === "instructions" && have?.text === next.instructions;
        if (have?.state === "edited" && !restore.includes(item) && !kept) return [key, have];
        if (have?.state === "synced" && have.version === want.version) return [key, have];
        work.push(key);
        return [key, { ...want, state: "applying" as ItemState }];
      }));
      if (work.length === 0) { applied = revision; return report(); }
      const total = work.length;
      progress = { done: 0, total };
      report();
      work.forEach((key, i) => setTimeout(() => {
        if (next.revision !== revision) return;
        disk.set(key, { ...disk.get(key)!, state: "synced" });
        progress = i + 1 === total ? undefined : { done: i + 1, total };
        if (i + 1 === total) applied = revision;
        report();
      }, 700 * (i + 1)));
    },
    /** Waits for the working Claude Code job, updates, then reports the result. Nothing is installed. */
    toolUpdate(command: { action: string; tool?: string; enabled?: boolean }) {
      if (command.action === "automatic") { updates.automatic = command.enabled === true; return report(); }
      if (command.tool !== "claude") return;
      updates.tools.claude = { state: "queued", ...claudeUpdate };
      report();
      setTimeout(() => { updates.tools.claude = { state: "updating", ...claudeUpdate }; report(); }, 4000);
      setTimeout(() => {
        updates.tools.claude = process.env.PITWALL_SAMPLE_UPDATE === "fail"
          ? { state: "failed", ...claudeUpdate, summary: "The updater exited with code 1." }
          : { state: "updated", current: claudeUpdate.latest, summary: `Updated from ${claudeUpdate.current} to ${claudeUpdate.latest}.` };
        report();
      }, 7000);
    },
    resolve(request: string, url: string) {
      const folder = url.match(/^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/tree\/[^/]+\/(.+?)\/?$/);
      const name = folder?.[2]?.split("/").at(-1)?.toLowerCase().replace(/[^a-z0-9-]/g, "-");
      const result = url.includes("bad") ? { ok: false, error: "GitHub has no folder at that path on that branch." }
        : !folder || !name ? { ok: false, error: "Use a public GitHub folder URL, such as https://github.com/owner/repo/tree/main/skills/name." }
          : { ok: true, skill: { ...sampleSkill(folder[1]!, folder[2]!, describedSkills[name] ?? `Pinned from ${folder[1]}.`, 4, 9_216), name } };
      setTimeout(() => send({ type: "loadout.resolved", request, result }), 900);
    },
  };
}

const online = await pairComputer("Studio Mac");
await pairComputer("Build box");
let seq = 0, stopping = false, link: WebSocket | undefined;
const sendLink = (frame: Record<string, unknown>) => { if (link?.readyState === WebSocket.OPEN) link.send(JSON.stringify({ ...frame, seq: ++seq })); };
const daemonLoadout = fakeLoadoutDaemon(sendLink);
// Reconnects when wrangler reloads the Worker after a source edit. Every frame is idempotent.
async function connect(): Promise<void> {
  const socket = link = new WebSocket(`${origin.replace(/^http/, "ws")}/link`, { headers: { authorization: `Bearer ${online.key}` } } as never);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  for (const worker of workers) sendLink({ type: "worker.update", worker });
  for (const job of jobs) sendLink({ type: "job.upsert", job });
  events.forEach(([job, minutes, kind, line], i) => sendLink({ type: "event.append", event: { id: `e${i}`, job, at: at(minutes), kind, line } }));
  for (const message of messages) sendLink({ type: "message.append", message });
  socket.onmessage = ({ data }) => {
    const command = JSON.parse(String(data)) as { type: string; seq: number; job?: string; stream?: string; loadout?: Loadout; restore?: string[]; request?: string; url?: string; command?: { action: string } };
    if (command.type === "ack") return;
    // The daemon applies loadout messages by revision and request id, so it never acks them.
    if (command.type === "loadout.apply") return daemonLoadout.apply(command.loadout!, command.restore ?? []);
    if (command.type === "loadout.resolve") return daemonLoadout.resolve(command.request!, command.url!);
    if (command.type === "tool.update") return daemonLoadout.toolUpdate(command.command!);
    socket.send(JSON.stringify({ type: "ack", upTo: command.seq }));
    if (command.type === "transcript.open") socket.send(JSON.stringify({ type: "transcript.data", stream: command.stream, job: command.job, text: transcript, done: true }));
  };
  socket.onclose = retry;
}
let paused = false;
function retry(): void { if (!stopping && !paused) setTimeout(() => connect().catch(retry), 500); }
await connect();
process.on("SIGUSR1", () => {
  paused = !paused;
  if (paused) link?.close(); else connect().catch(retry);
  console.log(paused ? "Studio Mac disconnected." : "Studio Mac reconnecting.");
});
const saved = await fetch(`${origin}/api/loadout/save`, { method: "POST", headers: { origin, cookie, "content-type": "application/json" },
  body: JSON.stringify({ daemon: online.daemonId, base: 0, loadout, restore: [] }) });
if (!saved.ok) throw new Error(`saving the sample loadout failed with ${saved.status}`);

const { url } = await ownerLink(origin,cookie);
console.log(JSON.stringify({ origin, signInFile: privateLinkFile(url), job: `${origin}/job?daemon=${encodeURIComponent(online.daemonId)}&job=job-188`, loadout: `${origin}/loadout?daemon=${encodeURIComponent(online.daemonId)}` }));
await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
stopping = true;
link?.close();
await dev.stop();
