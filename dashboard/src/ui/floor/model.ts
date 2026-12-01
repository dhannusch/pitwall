import { z } from "zod";
import { Job, Worker } from "@pitwall/protocol";

const instant = z.iso.datetime().transform(s => new Date(s));
export const FloorState = z.object({
  daemons: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean(), lastSeenAt: z.number().nullable() })),
  workers: z.array(Worker.extend({ daemon: z.string() })),
  jobs: z.array(Job.extend({ daemon: z.string() })),
  activity: z.array(z.object({ daemon: z.string(), job: z.string(), firstAt: instant, lastAt: instant,
    line: z.string(), kind: z.string() })),
});
export type FloorState = z.infer<typeof FloorState>;
export const active = (job: { state: string }): boolean => ["submitted", "working", "input-required"].includes(job.state);

export const states = {
  submitted: { label: "Starting", line: "Waiting for the worker to start." },
  working: { label: "Working", line: "Waiting for the next activity." },
  "input-required": { label: "Needs input", line: "Waiting for the hiring agent to answer." },
  completed: { label: "Completed", line: "Job completed." },
  canceled: { label: "Canceled", line: "Job stopped." },
  failed: { label: "Failed", line: "Job failed." },
} as const;

