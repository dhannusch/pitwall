import { z } from "zod";
import { Event, Job, Message, PublishError, Worker } from "@pitwall/protocol";

export const PublishView = z.object({
  supported: z.boolean(),
  state: z.enum(["idle", "pending", "failed"]),
  error: PublishError.optional(),
});
export type PublishView = z.infer<typeof PublishView>;

export const JobView = z.object({
  daemon: z.object({ id: z.string(), name: z.string(), connected: z.boolean(), revoked: z.boolean().optional() }),
  worker: Worker.nullable(), job: Job, events: z.array(Event), messages: z.array(Message),
  publish: PublishView.default({ supported: false, state: "idle" }),
});
export type JobView = z.infer<typeof JobView>;
