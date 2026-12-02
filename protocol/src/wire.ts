import { z } from "zod";
import { DaemonId, Event, Job, JobId, Message, Worker } from "./model.ts";

const seq = z.int().positive();

const Ack = z.object({ type: z.literal("ack"), upTo: z.int().nonnegative() });

export const Loadout = z.object({});
export type Loadout = z.infer<typeof Loadout>;

export const DaemonMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    seq,
    daemonId: DaemonId,
    version: z.string(),
    workers: z.array(Worker),
  }),
  z.object({ type: z.literal("worker.update"), seq, worker: Worker }),
  z.object({ type: z.literal("job.upsert"), seq, job: Job }),
  z.object({ type: z.literal("message.append"), seq, message: Message }),
  z.object({ type: z.literal("event.append"), seq, event: Event }),
  z.object({ type: z.literal("transcript.chunk"), seq, job: JobId, text: z.string() }),
  Ack,
]);
export type DaemonMessage = z.infer<typeof DaemonMessage>;

export const DashboardMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("job.stop"), seq, job: JobId }),
  z.object({ type: z.literal("transcript.open"), seq, job: JobId, stream: z.string().uuid().optional() }),
  z.object({ type: z.literal("transcript.close"), seq, job: JobId, stream: z.string().uuid().optional() }),
  z.object({ type: z.literal("loadout.apply"), seq, loadout: Loadout }),
  Ack,
]);
export type DashboardMessage = z.infer<typeof DashboardMessage>;

export type WireIssue = { path: string; message: string };
export type Parsed<T> =
  | { ok: true; message: T }
  | { ok: false; issues: readonly WireIssue[] };

const parser =
  <T>(schema: z.ZodType<T>) =>
  (input: unknown): Parsed<T> => {
    const result = schema.safeParse(input);
    if (result.success) return { ok: true, message: result.data };
    return {
      ok: false,
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    };
  };

export const parseDaemonMessage = parser(DaemonMessage);
export const parseDashboardMessage = parser(DashboardMessage);


/** Transient frames bypass the durable event/outbox sequence entirely. */
export const TranscriptFrame = z.object({
  type: z.literal("transcript.data"), stream: z.string().uuid(), job: JobId,
  text: z.string().max(32768), done: z.boolean(),
  error: z.enum(["unavailable", "too-large", "disconnected"]).optional(),
});
export type TranscriptFrame = z.infer<typeof TranscriptFrame>;
export const parseTranscriptFrame = parser(TranscriptFrame);
