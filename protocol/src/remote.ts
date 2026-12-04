import { z } from "zod";

const text = z.string().trim().min(1).max(64_000);
const id = z.string().min(1).max(100);
/** Public connector operations. Internal bridge calls and login/configuration commands are excluded. */
export const RemoteRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("run"), task: text, worker: z.enum(["claude", "codex", "auto"]).default("auto"), dir: z.string().min(1).max(4096).optional(), parent: id.optional() }),
  z.object({ op: z.literal("status"), job: id.optional() }),
  z.object({ op: z.literal("reply"), job: id, text }),
  z.object({ op: z.literal("stop"), job: id }),
  z.object({ op: z.literal("usage") }),
  z.object({ op: z.literal("inbox"), after: z.int().nonnegative().default(0) }),
  z.object({ op: z.literal("thread"), job: id }),
  z.object({ op: z.literal("roots") }),
  z.object({ op: z.literal("allow"), path: z.string().min(1).max(4096) }),
  z.object({ op: z.literal("disallow"), path: z.string().min(1).max(4096) }),
]);
export type RemoteRequest = z.infer<typeof RemoteRequest>;
export const RemoteResult = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string().max(100), message: z.string().max(2000), job: z.unknown().optional() }) }),
]);
export type RemoteResult = z.infer<typeof RemoteResult>;
