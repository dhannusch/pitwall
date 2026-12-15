import { z } from "zod";
import { Tool } from "./tool.ts";

const id = <B extends string>() => z.string().min(1).brand<B>();

export const WorkerId = id<"WorkerId">();
export type WorkerId = z.infer<typeof WorkerId>;
export const JobId = id<"JobId">();
export type JobId = z.infer<typeof JobId>;
export const MessageId = id<"MessageId">();
export type MessageId = z.infer<typeof MessageId>;
export const EventId = id<"EventId">();
export type EventId = z.infer<typeof EventId>;
export const AgentId = id<"AgentId">();
export type AgentId = z.infer<typeof AgentId>;
export const DaemonId = id<"DaemonId">();
export type DaemonId = z.infer<typeof DaemonId>;

const isoDate = z.iso.datetime().transform((s) => new Date(s));

export const WorkerLimit = z.object({
  window: z.enum(["5h", "week"]),
  usedPercent: z.number().min(0).optional(),
  status: z.enum(["allowed", "allowed_warning", "rejected"]).optional(),
  resetsAt: isoDate,
});
export type WorkerLimit = z.infer<typeof WorkerLimit>;

export const Worker = z.object({
  id: WorkerId,
  tool: Tool,
  plan: z.string(),
  login: z.enum(["ok", "expired", "missing"]),
  limits: z.array(WorkerLimit),
});
export type Worker = z.infer<typeof Worker>;

export const DISMISS_UNTRACKED_FEATURE = "dismiss-untracked";

export const JobState = z.enum([
  "submitted",
  "working",
  "idle",
  "input-required",
  "completed",
  "canceled",
  "failed",
]);
export type JobState = z.infer<typeof JobState>;

export const JobResult = z.object({
  summary: z.string(),
  files: z.array(z.string()),
  diff: z.string().optional(),
  branch: z.string().optional(),
});
export type JobResult = z.infer<typeof JobResult>;

/** The pull request Pitwall opened for a job's branch. Older readers ignore this field. */
export const JobPr = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  number: z.int().positive().optional(),
});
export type JobPr = z.infer<typeof JobPr>;

export const Job = z.object({
  id: JobId,
  parent: JobId.optional(),
  requestedBy: AgentId,
  worker: WorkerId,
  /** A short human title from the hiring agent. Older jobs have none; show `jobTitle(job)` instead. */
  title: z.string().max(200).optional(),
  /** A title the daemon generated with the job's own tool, filled in after the job starts. Older readers ignore it. */
  generatedTitle: z.string().max(200).optional(),
  task: z.string(),
  dir: z.string(),
  sessionId: z.string().optional(),
  state: JobState,
  /** Last worker progress in Unix milliseconds, present once a working job goes quiet. */
  silentSinceMs: z.int().nonnegative().optional(),
  result: JobResult.optional(),
  untracked: z.boolean().optional(),
  dismissed: z.literal(true).optional(),
  pr: JobPr.optional(),
});
export type Job = z.infer<typeof Job>;

export const Message = z.object({
  id: MessageId,
  job: JobId,
  from: z.union([
    z.object({ owner: z.literal(true) }),
    z.object({ agent: AgentId }),
    z.object({ worker: JobId }),
  ]),
  kind: z.enum(["question", "answer", "steer", "note", "result"]),
  body: z.string(),
  at: isoDate,
});
export type Message = z.infer<typeof Message>;

export const Event = z.object({
  id: EventId,
  job: JobId,
  at: isoDate,
  kind: z.enum(["message", "tool", "file", "usage"]),
  line: z.string(),
});
export type Event = z.infer<typeof Event>;
