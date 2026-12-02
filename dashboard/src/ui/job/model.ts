import { z } from "zod";
import { Event, Job, Message, Worker } from "@pitwall/protocol";

export const JobView = z.object({
  daemon: z.object({ id: z.string(), name: z.string(), connected: z.boolean() }),
  worker: Worker.nullable(), job: Job, events: z.array(Event), messages: z.array(Message),
});
export type JobView = z.infer<typeof JobView>;
