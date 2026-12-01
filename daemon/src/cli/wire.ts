import { z } from "zod";

export const errorCodes = [
  "bad_args",
  "bad_config",
  "daemon_unavailable",
  "dir_not_found",
  "dir_not_allowed",
  "not_a_repo",
  "folder_failed",
  "job_not_found",
  "job_closed",
  "no_worker",
  "internal",
] as const;
export type ErrorCode = (typeof errorCodes)[number];

/** An error the CLI reports as `{ error: { code, message } }`. Agents branch on `code`. */
export class PitwallError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const WorkerChoice = z.enum(["claude", "codex", "auto"]);
export type WorkerChoice = z.infer<typeof WorkerChoice>;

const text = z.string().trim().min(1);

/** One request from the CLI to the daemon, sent as one JSON line over the socket. */
export const Request = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("run"),
    task: text,
    worker: WorkerChoice,
    dir: z.string().optional(),
    agent: text,
    wait: z.boolean(),
  }),
  z.object({ op: z.literal("status"), job: text.optional() }),
  z.object({ op: z.literal("reply"), job: text, text, agent: text, wait: z.boolean() }),
  z.object({ op: z.literal("stop"), job: text }),
  z.object({ op: z.literal("usage") }),
]);
export type Request = z.infer<typeof Request>;
export type RequestOf<Op extends Request["op"]> = Extract<Request, { op: Op }>;

export type ErrorBody = { code: ErrorCode; message: string };

export const Response = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.enum(errorCodes), message: z.string() }) }),
]);
export type Response = { ok: true; result: unknown } | { ok: false; error: ErrorBody };
