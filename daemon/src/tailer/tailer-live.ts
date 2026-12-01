// Live check for the tailer: runs `claude -p` and `codex exec` directly, without Pitwall, in a fresh
// folder under $TMPDIR, while the tailer reads the real log roots into a temp store. Passes when
// both runs show up there as untracked jobs. It only reads the logs.
//
//   node src/tailer/tailer-live.ts [--claude-model opus]
//
// The owner's default Claude model may need extra usage credits in print mode, hence the flag.

import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { workerEnv } from "../drivers/env.ts";
import { Store } from "../store/store.ts";
import { defaultRoots, openTailer, startTailer } from "./tailer.ts";

const { values } = parseArgs({ options: { "claude-model": { type: "string" } } });
const model = values["claude-model"];

const work = realpathSync(mkdtempSync(join(tmpdir(), "pitwall-tailer-live-")));
const dbPath = join(mkdtempSync(join(tmpdir(), "pitwall-tailer-store-")), "store.db");
const store = Store.open(dbPath);
const roots = defaultRoots();
const env = workerEnv(process.env, []);
console.log(JSON.stringify({ work, dbPath, roots }));

// One scan with nothing to adopt shows what a poll costs on this computer.
const probe = openTailer({ store, dbPath: `${dbPath}.probe`, roots, isTracked: () => true, since: new Date() });
const scanStart = performance.now();
await probe.scan();
probe.close();
console.log(`idle scan ${Math.round(performance.now() - scanStart)} ms`);

const stop = startTailer({ store, dbPath, roots, isTracked: () => false, since: new Date(), settleMs: 2000, pollMs: 500 });

const ours = () => store.listJobs().filter((job) => job.dir === work);
// Every state each job was seen in, sampled while the runs go.
const seen = new Map<string, string[]>();
const sample = () => {
  for (const job of ours()) {
    const states = seen.get(job.id) ?? [];
    if (states.at(-1) !== job.state) states.push(job.state);
    seen.set(job.id, states);
  }
};
const sampler = setInterval(sample, 100);

// stdin is closed at once: `claude -p` reads a piped stdin to its end before it starts.
const run = async (bin: string, args: string[]) => {
  const running = promisify(execFile)(bin, args, { cwd: work, env, encoding: "utf8" });
  running.child.stdin?.end();
  const { stdout } = await running;
  console.log(`${bin}: ${stdout.trim().split("\n").at(-1)}`);
};
await run("claude", ["-p", ...(model ? ["--model", model] : []), "say hi"]);
await run("codex", ["exec", "--skip-git-repo-check", "say hi"]);

const deadline = Date.now() + 30_000;
while (Date.now() < deadline && !["claude", "codex"].every((tool) => ours().some((j) => j.worker === tool && j.state === "completed"))) {
  await sleep(250);
}
await stop();
clearInterval(sampler);
sample();

const jobs = ours();
for (const job of jobs) {
  console.log(JSON.stringify(job));
  console.log(`  states seen: ${seen.get(job.id)?.join(" -> ")}`);
  for (const event of store.listEvents(job.id)) console.log(`  ${event.kind} ${event.line}`);
}
console.log(`other untracked jobs seen in the window: ${store.listJobs().length - jobs.length}`);
console.log(JSON.stringify(store.listWorkers()));
store.close();

const passed = ["claude", "codex"].every((tool) => jobs.some((j) => j.worker === tool && j.untracked && j.state === "completed"));
console.log(passed ? "PASS" : "FAIL");
process.exitCode = passed ? 0 : 1;
