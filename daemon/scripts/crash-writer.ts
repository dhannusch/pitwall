import { parseArgs } from "node:util";
import { AgentId, EventId, JobId, MessageId, WorkerId, type Message, type Worker } from "@pitwall/protocol";
import { Store } from "../src/store/store.ts";

const { values } = parseArgs({
  options: { db: { type: "string" }, run: { type: "string" }, split: { type: "boolean", default: false } },
});
if (values.db === undefined || values.run === undefined) throw new Error("usage: crash-writer --db <path> --run <n>");

const store = Store.open(values.db);
const worker: Worker = {
  id: WorkerId.parse("claude-max"),
  tool: "claude",
  plan: "max",
  login: "ok",
  limits: [{ window: "5h", resetsAt: new Date() }],
};
const padding = "x".repeat(5000);
process.stdout.write("ready\n");

for (let n = 0; ; n++) {
  const job = {
    id: JobId.parse(`run${values.run}-job${n}`),
    requestedBy: AgentId.parse("crash-loop"),
    worker: worker.id,
    task: `job ${n} ${padding}`,
    dir: "/repo",
  };
  store.createJob(job);
  store.createJob(job);
  store.updateJob(job.id, { move: "start", sessionId: `session-${job.id}` });
  for (let i = 0; i < 2; i++) {
    const message: Message = {
      id: MessageId.parse(`${job.id}-msg${i}`),
      job: job.id,
      from: { worker: job.id },
      kind: "note",
      body: padding,
      at: new Date(),
    };
    store.appendMessage(message);
    store.appendMessage(message);
  }
  for (let i = 0; i < 3; i++) {
    store.appendEvent({ id: EventId.parse(`${job.id}-evt${i}`), job: job.id, at: new Date(), kind: "tool", line: padding });
  }
  const result = { summary: `done ${n} ${padding}`, files: ["a.txt"] };
  if (values.split) {
    store.updateJob(job.id, { move: "complete" });
    store.updateJob(job.id, { result });
  } else {
    store.updateJob(job.id, { move: "complete", result });
  }
  store.upsertWorker(worker);
}
