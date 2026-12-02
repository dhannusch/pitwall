// P10 review helper. Run beside a logged-in worker against a local dashboard.
// Browser opens the printed job URL, streams its transcript, and confirms Stop job.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WorkerId } from "@pitwall/protocol";
import { Jobs } from "../../daemon/src/jobs.ts";
import { drivers } from "../../daemon/src/daemon.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { remoteJobs } from "../../daemon/src/stream.ts";
import { approve, signIn } from "./dev.ts";

const origin = process.env.PITWALL_REVIEW_URL;
const admin = process.env.PITWALL_REVIEW_ADMIN;
if (!origin || !admin || !["127.0.0.1", "localhost", "host.docker.internal"].includes(new URL(origin).hostname)) throw new Error("Set local review URL and admin key.");
const home = mkdtempSync(join(tmpdir(), "pw-job-review-"));
const store = Store.open(join(home, "store.db"));
store.upsertWorker({ id: WorkerId.parse("claude"), tool: "claude", plan: "unknown", login: "ok", limits: [] });
const jobs = new Jobs({ store, jobsDir: join(home, "jobs"), dataHome: home, config: () => ({ roots: [] }), drivers });
const cookie = await signIn(origin, admin);
const approvals: Promise<void>[] = [];
await pair({ home, dashboardUrl: origin, name: "P10 review computer", pollMs: 100, showCode: code => { approvals.push(approve(origin, cookie, code)); } });
await Promise.all(approvals);
let marker = "";
const task = "This is a local Pitwall stop-button smoke test. Run these four separate shell commands in order: cat /proc/sys/kernel/random/uuid; printf checking; sleep 25; printf verifying; sleep 25; printf ready. The commands after cat are three separate calls, with each printf and its following sleep together. The short waits let the owner test Stop job from a phone. Do not write files. Do not repeat the generated UUID in your final answer. Finish with only Ready.";
let sawMarker = false, stopReceivedAt: number | undefined;
const handler = remoteJobs({ store, jobs });
const link = startLink({ store, home, dashboardUrl: origin, followStore: true, onCommand: (command, send, signal) => {
  if (command.type === "job.stop") stopReceivedAt = Date.now();
  return handler(command, frame => {
    if (frame.type === "transcript.data") { const match = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i.exec(frame.text); if (match) { marker = match[0]; sawMarker = true; } }
    return send(frame);
  }, signal);
} });
try {
  const job = await jobs.run({ op: "run", wait: false, worker: "claude", agent: "job-live", task });
  // pair() returns the paired computer identity; never read its credential file.
  const state = await (await fetch(origin + "/api/state", { headers: { cookie } })).json() as { daemons: { id: string; name: string }[] };
  const daemon = state.daemons.filter(d => d.name === "P10 review computer").at(-1)!;
  const metadata = { home, daemon: daemon.id, job: job.id, marker, url: `/job?daemon=${encodeURIComponent(daemon.id)}&job=${job.id}` };
  writeFileSync("/tmp/pitwall-p10-review.json", JSON.stringify(metadata));
  console.log(`Open job ${metadata.url}; evidence ${home}/result.json`);
  for (let i = 0; i < 2400; i++) {
    const current = jobs.get(job.id);
    if (current.state === "canceled") {
      const stoppedAt = Date.now();
      const result = { ...metadata, stoppedAt, stopReceivedAt, localStopMs: stopReceivedAt ? stoppedAt - stopReceivedAt : null, state: current.state, sawMarker, marker };
      writeFileSync(join(home, "result.json"), JSON.stringify(result));
      console.log(JSON.stringify({ state: result.state, localStopMs: result.localStopMs, sawMarker }));
      if (process.argv.includes("--keep")) await new Promise<void>(resolve => { process.once("SIGTERM", resolve); process.once("SIGINT", resolve); });
      break;
    }
    if (["completed", "failed"].includes(current.state)) throw new Error("Job ended before browser stop: " + current.state);
    await sleep(100);
  }
} finally { link.close(); await jobs.close(); store.close(); }
