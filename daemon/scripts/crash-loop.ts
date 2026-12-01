import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Job } from "@pitwall/protocol";
import { Store } from "../src/store/store.ts";

const { values } = parseArgs({
  options: { runs: { type: "string", default: "100" }, split: { type: "boolean", default: false } },
});
const runs = Number(values.runs);
const dir = mkdtempSync(join(tmpdir(), "pitwall-crash-"));
const db = join(dir, "store.db");
const writer = fileURLToPath(new URL("./crash-writer.ts", import.meta.url));

function problemWith(store: Store, job: Job): string | undefined {
  const messages = store.listMessages(job.id).length;
  const events = store.listEvents(job.id).length;
  switch (job.state) {
    case "submitted":
      if (job.sessionId === undefined && messages + events === 0) return undefined;
      return "submitted with later writes";
    case "working":
      if (job.sessionId !== undefined && job.result === undefined) return undefined;
      return "working without a session, or with a result";
    case "completed":
      if (job.result !== undefined && messages === 2 && events === 3) return undefined;
      return `completed with result=${job.result !== undefined} messages=${messages} events=${events}`;
    default:
      return `in state ${job.state}`;
  }
}

function check() {
  const store = Store.open(db);
  try {
    const raw = new DatabaseSync(db);
    const integrity = raw.prepare("PRAGMA integrity_check").all();
    raw.close();
    const jobs = store.listJobs();
    const problems = jobs.flatMap((job) => {
      const problem = problemWith(store, job);
      return problem === undefined ? [] : [`${job.id}: ${problem}`];
    });
    return { integrity: JSON.stringify(integrity), jobs, problems };
  } finally {
    store.close();
  }
}

const count = (tally: Map<string, number>, key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);
const show = (tally: Map<string, number>) => [...tally].map(([key, n]) => `${key} ${n}`).join(", ");

const newestStateAtKill = new Map<string, number>();
const seenProblems = new Set<string>();
const openFailures: string[] = [];
let integrityFailures = 0;
let last = check();

for (let run = 1; run <= runs; run++) {
  const args = ["--db", db, "--run", String(run), ...(values.split ? ["--split"] : [])];
  const child = spawn(process.execPath, [...process.execArgv, "--disable-warning=ExperimentalWarning", writer, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  await Promise.race([once(createInterface({ input: child.stdout }), "line"), exited]);
  if (child.exitCode !== null) throw new Error(`run ${run}: writer exited with ${child.exitCode} before it was ready`);
  await sleep(Math.random() * 30);
  child.kill("SIGKILL");
  const [, signal] = await exited;
  if (signal !== "SIGKILL") throw new Error(`run ${run}: writer ended with ${signal} instead of SIGKILL`);

  try {
    last = check();
  } catch (error) {
    openFailures.push(`run ${run}: ${String(error)}`);
    continue;
  }
  if (last.integrity !== JSON.stringify([{ integrity_check: "ok" }])) integrityFailures++;
  for (const problem of last.problems) seenProblems.add(problem);
  const newest = last.jobs.filter((job) => job.id.startsWith(`run${run}-`)).at(-1);
  count(newestStateAtKill, newest?.state ?? "before the first job");
}

const byState = new Map<string, number>();
for (const job of last.jobs) count(byState, job.state);
console.log(`mode: ${values.split ? "split (complete and result in two writes, a control)" : "atomic"}`);
console.log(`runs: ${runs}, each killed with SIGKILL while writing`);
console.log(`store opened and every row parsed: ${runs - openFailures.length}/${runs}`);
for (const failure of openFailures.slice(0, 5)) console.log(`  ${failure}`);
console.log(`integrity_check failures: ${integrityFailures}`);
console.log(`jobs at the end: ${last.jobs.length} (${show(byState)})`);
console.log(`newest job's state after each kill: ${show(newestStateAtKill)}`);
console.log(`database size: ${(statSync(db).size / 1e6).toFixed(1)} MB`);
console.log(`half-written jobs: ${seenProblems.size}`);
for (const problem of [...seenProblems].slice(0, 5)) console.log(`  ${problem}`);
if (openFailures.length + integrityFailures + seenProblems.size === 0) {
  rmSync(dir, { recursive: true });
} else {
  console.log(`kept the database at ${db}`);
  process.exitCode = 1;
}
