// P11 phone check. Run only after the owner enables notifications on the review installation.
// Sends four synthetic events through the real authenticated daemon link. No CLI jobs or logins change.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AgentId, JobId, WorkerId } from "@pitwall/protocol";
import { Store } from "../../daemon/src/store/store.ts";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { approve, signIn } from "./dev.ts";

const origin = process.env.PITWALL_REVIEW_URL;
const admin = process.env.PITWALL_REVIEW_ADMIN;
if (!origin || !admin) throw new Error("Set the review URL and admin key.");
const url = new URL(origin);
if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("Use HTTPS for the phone check.");
const home = mkdtempSync(join(tmpdir(), "pw-push-review-"));
const store = Store.open(join(home, "store.db"));
const worker = { id: WorkerId.parse("codex"), tool: "codex" as const, login: "ok" as const, plan: "Notification test", limits: [{ window: "5h" as const, usedPercent: 50, resetsAt: new Date(Date.now() + 3600_000) }] };
store.upsertWorker(worker);
const cookie = await signIn(origin, admin);
const approvals: Promise<void>[] = [];
await pair({ home, dashboardUrl: origin, name: "Notification check", pollMs: 100, showCode: code => { approvals.push(approve(origin, cookie, code)); } });
await Promise.all(approvals);
const link = startLink({ store, home, dashboardUrl: origin, followStore: true });
const done = JobId.parse("push-completed-" + Date.now()), failed = JobId.parse("push-failed-" + Date.now());
for (const id of [done, failed]) {
  store.createJob({ id, worker: worker.id, requestedBy: AgentId.parse("notification-check"), task: "Notification delivery test", dir: "/notification-test" });
  store.updateJob(id, { move: "start" });
}
try {
  await sleep(2000);
  store.updateJob(done, { move: "complete", result: { summary: "Notification test completed.", files: [] } });
  console.log("Triggered: Job completed"); await sleep(2000);
  store.updateJob(failed, { move: "fail", result: { summary: "Intentional notification test failure.", files: [] } });
  console.log("Triggered: Job failed"); await sleep(2000);
  store.upsertWorker({ ...worker, login: "expired" });
  console.log("Triggered: Worker sign-in expired"); await sleep(2000);
  store.upsertWorker({ ...worker, login: "expired", limits: [{ ...worker.limits[0]!, usedPercent: 81 }] });
  console.log("Triggered: Plan usage above 80%");
  await sleep(3000);
  console.log("Confirm all four notifications arrived on the iPhone. This helper does not claim receipt.");
} finally { link.close(); store.close(); }
