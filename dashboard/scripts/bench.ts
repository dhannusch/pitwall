// Event delay from daemon enqueue to Durable Object storage, against a baseline Worker that only acks:
//
//   node dashboard/scripts/bench.ts [--runs 5] [--events 200] [--rate 20]
//
// Runs both under `wrangler dev`, alternating baseline and real runs. The delay is timed on the
// daemon from `enqueue` until the ack covering that seq arrives. The real dashboard acks only after
// the write commits, so this bounds enqueue-to-storage from above. For the real side it also reports
// the Durable Object's receivedAt minus the event's enqueue time. Binds local ports.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { DaemonId, EventId, JobId, WorkerId, type Worker } from "@pitwall/protocol";
import { openLinkDb, writeCredentials } from "../../daemon/src/link/db.ts";
import { pair, startLink } from "../../daemon/src/link/index.ts";
import { Store } from "../../daemon/src/store/store.ts";
import { approve, percentile, signIn, wranglerDev, type Dev } from "./dev.ts";

const { values } = parseArgs({
  options: { runs: { type: "string", default: "5" }, events: { type: "string", default: "200" }, rate: { type: "string", default: "20" } },
});
const runs = Number(values.runs);
const perRun = Number(values.events);
const intervalMs = 1000 / Number(values.rate);

const dir = mkdtempSync(join(tmpdir(), "pitwall-bench-"));
const adminKey = randomBytes(24).toString("base64url");
const worker: Worker = { id: WorkerId.parse("claude-max"), tool: "claude", plan: "max", login: "ok", limits: [] };

type Side = { name: "baseline" | "real"; dev: Dev; home: string; store: Store; daemonId: string; cookie?: string };

async function side(name: Side["name"], dev: Dev): Promise<Side> {
  const home = join(dir, name);
  if (name === "baseline") {
    const db = openLinkDb(home);
    writeCredentials(db, { dashboardUrl: dev.origin, daemonId: DaemonId.parse("bench"), key: "bench" });
    db.close();
    return { name, dev, home, store: Store.open(join(home, "store.db")), daemonId: "bench" };
  }
  const cookie = await signIn(dev.origin, adminKey);
  const approvals: Promise<void>[] = [];
  const daemonId = await pair({ home, dashboardUrl: dev.origin, pollMs: 100, showCode: (code) => void approvals.push(approve(dev.origin, cookie, code)) });
  await Promise.all(approvals);
  return { name, dev, home, store: Store.open(join(home, "store.db")), daemonId, cookie };
}

async function run(s: Side, index: number) {
  const link = startLink({ store: s.store, home: s.home, dashboardUrl: s.dev.origin });
  await link.acked(link.enqueue({ type: "worker.update", worker }));
  const job = JobId.parse(`job-${s.name}-${index}`);
  const delays: number[] = [];
  let timedOut = 0;
  const acks: Promise<void>[] = [];
  for (let n = 1; n <= perRun; n++) {
    const started = performance.now();
    const seq = link.enqueue({
      type: "event.append",
      event: { id: EventId.parse(`${job}-evt-${n}`), job, at: new Date(), kind: "tool", line: `Bash step ${n} of a fake job` },
    });
    acks.push(
      Promise.race([link.acked(seq).then(() => true), sleep(30_000).then(() => false)]).then((acked) => {
        if (acked) delays.push(performance.now() - started);
        else timedOut++;
      }),
    );
    await sleep(intervalMs);
  }
  await Promise.all(acks);
  link.close();
  const sorted = delays.sort((a, b) => a - b);
  const result = { side: s.name, run: index, acked: sorted.length, timedOut, p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted.at(-1) ?? NaN };
  if (s.cookie === undefined) return { ...result, sorted, stored: undefined, serverSorted: [] };
  const stored = (await (await fetch(`${s.dev.origin}/api/events?daemon=${s.daemonId}&job=${job}`, { headers: { cookie: s.cookie } })).json()) as {
    at: string;
    receivedAt: number;
  }[];
  const serverSorted = stored.map((e) => e.receivedAt - Date.parse(e.at)).sort((a, b) => a - b);
  return { ...result, sorted, stored: stored.length, serverSorted };
}

const devs: Dev[] = [];
try {
  const baselineDev = await wranglerDev("bench/wrangler.jsonc", join(dir, "baseline-state"));
  devs.push(baselineDev);
  const realDev = await wranglerDev("wrangler.jsonc", join(dir, "real-state"), { PITWALL_ADMIN_KEY: adminKey });
  devs.push(realDev);
  const sides = [await side("baseline", baselineDev), await side("real", realDev)];

  const results: Awaited<ReturnType<typeof run>>[] = [];
  for (let i = 1; i <= runs; i++) {
    for (const s of sides) {
      const r = await run(s, i);
      results.push(r);
      const ms = (x: number) => `${x.toFixed(1)} ms`;
      const server = r.serverSorted.length > 0 ? `  DO receivedAt-at p95 ${ms(percentile(r.serverSorted, 95))}` : "";
      console.log(
        `${r.side.padEnd(8)} run ${i}: acked ${r.acked}/${perRun}${r.stored === undefined ? "" : `, stored ${r.stored}`}, ` +
          `p50 ${ms(r.p50)}, p95 ${ms(r.p95)}, max ${ms(r.max)}${server}`,
      );
    }
  }
  for (const name of ["baseline", "real"] as const) {
    const mine = results.filter((r) => r.side === name);
    const pooled = mine.flatMap((r) => r.sorted).sort((a, b) => a - b);
    const p95s = mine.map((r) => r.p95).sort((a, b) => a - b);
    const serverPooled = mine.flatMap((r) => r.serverSorted).sort((a, b) => a - b);
    console.log(
      `${name}: pooled p50 ${percentile(pooled, 50).toFixed(1)} ms, p95 ${percentile(pooled, 95).toFixed(1)} ms over ${pooled.length} events; ` +
        `per-run p95 median ${percentile(p95s, 50).toFixed(1)} ms, range ${p95s[0]?.toFixed(1)}-${p95s.at(-1)?.toFixed(1)} ms; ` +
        `timed out ${mine.reduce((n, r) => n + r.timedOut, 0)}` +
        (serverPooled.length > 0 ? `; DO receivedAt-at p95 ${percentile(serverPooled, 95)} ms` : ""),
    );
  }
} finally {
  await Promise.all(devs.map((d) => d.stop()));
  rmSync(dir, { recursive: true, force: true });
}
