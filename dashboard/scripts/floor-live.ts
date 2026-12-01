// P9 live check. Point this at a local dashboard and run beside the logged-in CLIs.
// PITWALL_REVIEW_URL=http://127.0.0.1:8787 PITWALL_REVIEW_ADMIN=... node dashboard/scripts/floor-live.ts
// --keep keeps the link connected for browser review after both jobs settle.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { WorkerId } from "@pitwall/protocol";
import { Jobs } from "../../daemon/src/jobs.ts";
import { drivers } from "../../daemon/src/daemon.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { approve, signIn } from "./dev.ts";

const origin = process.env.PITWALL_REVIEW_URL;
const admin = process.env.PITWALL_REVIEW_ADMIN;
if (!origin || !admin) throw new Error("Set PITWALL_REVIEW_URL and PITWALL_REVIEW_ADMIN for a local dashboard.");
const url = new URL(origin);
if (!["127.0.0.1", "localhost", "host.docker.internal"].includes(url.hostname)) throw new Error("Use a local dashboard.");
const home = mkdtempSync(join(tmpdir(), "pw-floor-"));
const store = Store.open(join(home, "store.db"));
for (const tool of ["claude", "codex"] as const) store.upsertWorker({
  id: WorkerId.parse(tool), tool, plan: "unknown", login: "ok", limits: [],
});
const jobs = new Jobs({ store, jobsDir: join(home, "jobs"), dataHome: home, config: () => ({ roots: [] }), drivers });
const cookie = await signIn(origin, admin);
const approvals: Promise<void>[] = [];
await pair({ home, dashboardUrl: origin, name: "Live check computer", pollMs: 100,
  showCode: code => { approvals.push(approve(origin, cookie, code)); } });
await Promise.all(approvals);
const link = startLink({ store, home, dashboardUrl: origin, followStore: true });
const read = async () => {
  const res = await fetch(`${origin}/api/floor`, { headers: { cookie } });
  if (!res.ok) throw new Error(`Floor returned ${res.status}`);
  return res.text();
};
let checks = 0;
const check = (label: string, pass: boolean) => {
  if (!pass) throw new Error(`FAIL ${label}`);
  checks++;
  console.log(`PASS ${label}`);
};
try {
  const task = "Check a tiny scratch workspace. Run three separate shell commands, in order: first `printf 'checking workspace\\n'; sleep 25`, then `printf 'verifying workspace\\n'; sleep 25`, then `printf 'workspace ready\\n'`. Do not write any files. Finish with one short sentence.";
  const runs = await Promise.all((["claude", "codex"] as const).map(worker => jobs.run({ op: "run", wait: false, worker, agent: "floor-live", task })));
  console.log(`Running ${runs.map(j => `${j.worker}:${j.id}`).join(" ")}`);
  const deadline = Date.now() + 180_000;
  let both = false;
  const seen = new Map(runs.map(j => [j.id, new Set<string>()]));
  while (Date.now() < deadline) {
    const html = await read();
    both ||= runs.every(j => html.includes(`data-job="${j.id}" data-state="working"`));
    for (const run of runs) {
      for (const event of store.listEvents(run.id)) if (event.kind === "tool") seen.get(run.id)!.add(event.line);
    }
    const current = runs.map(j => jobs.get(j.id));
    if (current.some(j => j.state === "failed" || j.state === "canceled")) throw new Error(JSON.stringify(current.map(j => ({ state: j.state, result: j.result }))));
    if (current.every(j => j.state === "completed")) {
      for (let i = 0; i < 40; i++) {
        const settled = await read();
        if (runs.every(j => settled.includes(`data-job="${j.id}" data-state="completed"`))) break;
        if (i === 39) throw new Error("Floor did not settle");
        await sleep(250);
      }
      check("both workers appear as working at the same time", both);
      check("both workers emit changing tool activity", [...seen.values()].every(lines => lines.size >= 3));
      check("both cards settle as completed", true);
      const workers = store.listWorkers();
      check("Codex reports a percentage", workers.some(w => w.tool === "codex" && w.limits.some(l => l.usedPercent !== undefined)));
      check("Claude reports status and reset time without a percentage", workers.some(w => w.tool === "claude" && w.limits.some(l => l.status !== undefined && l.resetsAt instanceof Date && l.usedPercent === undefined)));
      writeFileSync(join(home, "result.json"), JSON.stringify({ checks, jobs: runs.map(j => j.id) }));
      console.log(`${checks}/${checks} floor live checks passed. Evidence: ${home}/result.json`);
      if (process.argv.includes("--keep")) await new Promise<void>(resolve => {
        process.once("SIGTERM", resolve); process.once("SIGINT", resolve);
      });
      break;
    }
    await sleep(500);
  }
  if (!checks) throw new Error("Workers did not finish within 180 seconds");
} finally {
  await jobs.close();
  link.close();
  store.close();
  if (!process.argv.includes("--keep")) rmSync(home, { recursive: true, force: true });
}
