// Runs the real dashboard locally with sample data for browser review. No CLI runs and nothing is deployed.
// One paired computer streams sample jobs, a thread and a transcript. A second paired computer stays offline.
// Usage: node dashboard/scripts/sample-review.ts. It prints a one-time sign-in link, then runs until Ctrl-C.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { approve, signIn, wranglerDev } from "./dev.ts";

const adminKey = randomBytes(24).toString("hex");
const dev = await wranglerDev("wrangler.jsonc", mkdtempSync(join(tmpdir(), "pw-sample-")), { PITWALL_ADMIN_KEY: adminKey });
const origin = dev.origin;
const cookie = await signIn(origin, adminKey);
const post = (path: string, body: unknown) => fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function pairComputer(name: string): Promise<{ daemonId: string; key: string }> {
  const { code, claim } = await (await post("/pair/start", { name })).json() as { code: string; claim: string };
  await approve(origin, cookie, code);
  return await (await post("/pair/claim", { claim })).json() as { daemonId: string; key: string };
}

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const workers = [
  { id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [{ window: "5h", status: "allowed", resetsAt: inMinutes(133) }, { window: "week", status: "allowed_warning", resetsAt: inMinutes(4 * 1440 + 300) }] },
  { id: "codex", tool: "codex", plan: "Pro", login: "ok", limits: [{ window: "5h", usedPercent: 38, resetsAt: inMinutes(95) }, { window: "week", usedPercent: 71, resetsAt: inMinutes(2 * 1440 + 60) }] },
];
const jobs = [
  { id: "job-188", requestedBy: "grok", worker: "claude", task: "Add retries to webhook delivery in `bridge/webhook.ts`", dir: "/Users/owner/code/pitwall", state: "working" },
  { id: "job-187", requestedBy: "grok", worker: "codex", task: "Build the daily usage export", dir: "/Users/owner/code/ledger", state: "input-required" },
  { id: "job-190", requestedBy: "grok", worker: "codex", task: "Recover replay after a reconnect", dir: "/Users/owner/code/pitwall", state: "submitted" },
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

const online = await pairComputer("Studio Mac");
await pairComputer("Build box");
let seq = 0, stopping = false, link: WebSocket | undefined;
// Reconnects when wrangler reloads the Worker after a source edit. Every frame is idempotent.
async function connect(): Promise<void> {
  const socket = link = new WebSocket(`${origin.replace(/^http/, "ws")}/link`, { headers: { authorization: `Bearer ${online.key}` } } as never);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const send = (frame: Record<string, unknown>) => socket.send(JSON.stringify({ ...frame, seq: ++seq }));
  for (const worker of workers) send({ type: "worker.update", worker });
  for (const job of jobs) send({ type: "job.upsert", job });
  events.forEach(([job, minutes, kind, line], i) => send({ type: "event.append", event: { id: `e${i}`, job, at: at(minutes), kind, line } }));
  for (const message of messages) send({ type: "message.append", message });
  socket.onmessage = ({ data }) => {
    const command = JSON.parse(String(data)) as { type: string; seq: number; job?: string; stream?: string };
    if (command.type === "ack") return;
    socket.send(JSON.stringify({ type: "ack", upTo: command.seq }));
    if (command.type === "transcript.open") socket.send(JSON.stringify({ type: "transcript.data", stream: command.stream, job: command.job, text: transcript, done: true }));
  };
  socket.onclose = retry;
}
function retry(): void { if (!stopping) setTimeout(() => connect().catch(retry), 500); }
await connect();

const { url } = await (await fetch(origin + "/api/sign-in-link", { method: "POST", headers: { authorization: `Bearer ${adminKey}` } })).json() as { url: string };
console.log(JSON.stringify({ origin, signIn: url, job: `${origin}/job?daemon=${encodeURIComponent(online.daemonId)}&job=job-188` }));
await new Promise<void>(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
stopping = true;
link?.close();
await dev.stop();
