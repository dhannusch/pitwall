// Live check for the daemon link against `wrangler dev`:
//
//   node dashboard/scripts/live.ts [--mode block|reset] [--cut-seconds 30] [--rate 20]
//
// Pairs a daemon end to end, streams a fake job's events through a proxy, cuts the network for
// --cut-seconds while events keep coming (silently, or by resetting every connection), restores it, and checks the Durable Object holds every
// event exactly once and in order. Binds local ports, so run it outside a sandbox.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { AgentId, EventId, JobId, WorkerId } from "@pitwall/protocol";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { approve, signIn, startProxy, wranglerDev } from "./dev.ts";

const CutMode = z.enum(["block", "reset"]);

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "block" },
    "cut-seconds": { type: "string", default: "30" },
    rate: { type: "string", default: "20" },
  },
});
const mode = CutMode.parse(values.mode);
const cutMs = Number(values["cut-seconds"]) * 1000;
const intervalMs = 1000 / Number(values.rate);
const beforeMs = 10_000;
const afterMs = 10_000;

const dir = mkdtempSync(join(tmpdir(), "pitwall-live-"));
const home = join(dir, "home");
const adminKey = randomBytes(24).toString("base64url");
const dev = await wranglerDev("wrangler.jsonc", join(dir, "state"), { PITWALL_ADMIN_KEY: adminKey });
const proxy = await startProxy(new URL(dev.origin));
const t0 = Date.now();
const log = (line: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${line}`);

try {
  const cookie = await signIn(dev.origin, adminKey);
  log("owner signed in");
  const pairing: Promise<void>[] = [];
  const daemonId = await pair({
    home,
    dashboardUrl: proxy.origin,
    name: "live-check",
    pollMs: 500,
    showCode: (code) => {
      log(`daemon shows code ${code}; owner types it`);
      pairing.push(approve(dev.origin, cookie, code));
    },
  });
  await Promise.all(pairing);
  log(`paired as daemon ${daemonId}`);

  const store = Store.open(join(home, "store.db"));
  const worker = WorkerId.parse("claude-max");
  store.upsertWorker({ id: worker, tool: "claude", plan: "max", login: "ok", limits: [] });
  const link = startLink({ store, home, dashboardUrl: proxy.origin });
  const job = JobId.parse(`job-${Date.now()}`);
  const secret = `sk-ant-api03-${randomBytes(70).toString("base64url")}`;
  link.enqueue({
    type: "job.upsert",
    job: { id: job, requestedBy: AgentId.parse("grok"), worker, task: "fake job", dir: "/repo", state: "working" },
  });

  const enqueued: string[] = [];
  const ackedAt = new Map<string, number>();
  let lastSeq = 0;
  const streamFor = beforeMs + cutMs + afterMs;
  let phase: "before" | "cut" | "after" = "before";
  let restoredAt = 0;
  log(`streaming ${values.rate} events/s for ${streamFor / 1000}s, cutting at ${beforeMs / 1000}s for ${cutMs / 1000}s`);
  const start = Date.now();
  while (Date.now() - start < streamFor) {
    const elapsed = Date.now() - start;
    if (phase === "before" && elapsed >= beforeMs) {
      proxy.cut(mode);
      phase = "cut";
      log(`network cut (${mode}) after ${enqueued.length} events`);
    } else if (phase === "cut" && elapsed >= beforeMs + cutMs) {
      proxy.restore();
      phase = "after";
      restoredAt = Date.now();
      log(`network restored after ${enqueued.length} events`);
    }
    const id = `evt-${enqueued.length + 1}`;
    const line = enqueued.length === 5 ? `Bash curl -H "x-api-key: ${secret}"` : `Bash step ${enqueued.length + 1}`;
    lastSeq = link.enqueue({ type: "event.append", event: { id: EventId.parse(id), job, at: new Date(), kind: "tool", line } });
    enqueued.push(id);
    void link.acked(lastSeq).then(() => ackedAt.set(id, Date.now()));
    await sleep(intervalMs);
  }
  log(`stopped streaming after ${enqueued.length} events; waiting for the last ack`);
  await Promise.race([link.acked(lastSeq), sleep(60_000).then(() => Promise.reject(new Error("no ack within 60s")))]);
  const firstAckAfterRestore = Math.min(...[...ackedAt.values()].filter((t) => t >= restoredAt));
  log(`all acked; first ack after restore came ${((firstAckAfterRestore - restoredAt) / 1000).toFixed(1)}s after it`);
  link.close();
  store.close();

  const outbox = new DatabaseSync(join(home, "link.db"));
  const { n: leftInOutbox } = outbox.prepare("SELECT count(*) AS n FROM link_outbox").get() as { n: number };
  outbox.close();

  const stored = (await (await fetch(`${dev.origin}/api/events?daemon=${daemonId}&job=${job}`, { headers: { cookie } })).json()) as {
    id: string;
    line: string;
  }[];
  const state = (await (await fetch(`${dev.origin}/api/state`, { headers: { cookie } })).json()) as {
    daemons: { id: string; ackedSeq: number }[];
  };
  const ids = stored.map((e) => e.id);
  const missing = enqueued.filter((id) => !ids.includes(id));
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  const inOrder = ids.every((id, i) => id === enqueued[i]);
  const masked = stored[5]?.line === 'Bash curl -H "x-api-key: [masked Anthropic key]"' && !JSON.stringify(stored).includes(secret);
  const ackedSeq = state.daemons.find((d) => d.id === daemonId)?.ackedSeq;
  const report = {
    enqueued: enqueued.length,
    stored: stored.length,
    missing: missing.length,
    duplicates: duplicates.length,
    inOrder,
    masked,
    leftInOutbox,
    lastSeq,
    dashboardAckedSeq: ackedSeq,
  };
  console.log(JSON.stringify(report, null, 2));
  const ok = missing.length === 0 && duplicates.length === 0 && inOrder && masked && leftInOutbox === 0 && ackedSeq === lastSeq;
  console.log(ok ? "PASS: no event lost or duplicated" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  proxy.close();
  await dev.stop();
  rmSync(dir, { recursive: true, force: true });
}
