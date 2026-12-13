import { BridgeCall, JobTitle } from "@pitwall/protocol";
import { z } from "zod";

export const errorCodes = [
  "bad_args",
  "bad_config",
  "wait_timeout",
  "bridge_denied",
  "message_conflict",
  "daemon_unavailable",
  "no_service_manager",
  "autostart_failed",
  "bad_hooks_config",
  "hooks_failed",
  "dir_not_found",
  "dir_not_allowed",
  "not_a_repo",
  "folder_failed",
  "folder_pruned",
  "job_not_found",
  "job_closed",
  "no_worker",
  "no_branch",
  "job_running",
  "no_commits",
  "no_remote",
  "gh_missing",
  "gh_signed_out",
  "push_failed",
  "pr_failed",
  "internal",
] as const;
export type ErrorCode = (typeof errorCodes)[number];

/** An error the CLI reports as `{ error: { code, message } }`. Agents branch on `code`. */
export class PitwallError extends Error {
  readonly code: ErrorCode;
  readonly job?: unknown;
  constructor(code: ErrorCode, message: string, job?: unknown) {
    super(message);
    this.code = code;
    this.job = job;
  }
}

export const WorkerChoice = z.enum(["claude", "codex", "auto"]);
export type WorkerChoice = z.infer<typeof WorkerChoice>;

const timeout = z.number().positive().max(2147483).optional();
const text = z.string().trim().min(1);
/** A branch name that cannot be read as a flag or split into two arguments. */
export const BaseBranch = z.string().regex(/^[^-\s][^\s]{0,254}$/, "a branch name without spaces that does not start with -");

export const PruneAge = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** One request from the CLI to the daemon, sent as one JSON line over the socket. */
export const Request = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("run"),
    task: text,
    title: JobTitle.optional(),
    worker: WorkerChoice,
    dir: z.string().optional(),
    parent: text.optional(),
    agent: text,
    wait: z.boolean(),
    timeout,
  }).refine((r) => r.timeout === undefined || r.wait, "timeout requires wait"),
  z.object({ op: z.literal("status"), job: text.optional() }),
  z.object({ op: z.literal("reply"), job: text, text, agent: text, wait: z.boolean(), timeout, messageId: text.optional() }).refine((r) => r.timeout === undefined || r.wait, "timeout requires wait"),
  z.object({ op: z.literal("stop"), job: text }),
  z.object({
    op: z.literal("pr"),
    job: text,
    title: text.max(256).optional(),
    body: z.string().max(65536).optional(),
    base: BaseBranch.optional(),
    draft: z.boolean(),
  }),
  z.object({ op: z.literal("prune"), jobs: z.array(text), olderThan: PruneAge.default(1), yes: z.boolean(), force: z.boolean(), agent: text }),
  z.object({ op: z.literal("usage") }),
  z.object({ op: z.literal("setup-status") }),
  z.object({ op: z.literal("bridge"), call: BridgeCall }),
  z.object({ op: z.literal("inbox"), agent: text, after: z.int().nonnegative().default(0) }),
  z.object({ op: z.literal("thread"), job: text }),
  z.object({ op: z.literal("roots") }),
  z.object({ op: z.literal("allow"), path: text, agent: text }),
  z.object({ op: z.literal("disallow"), path: text, agent: text }),
]);
export type Request = z.infer<typeof Request>;
export type RequestOf<Op extends Request["op"]> = Extract<Request, { op: Op }>;

export type ErrorBody = { code: ErrorCode; message: string; job?: unknown };

export const Response = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.enum(errorCodes), message: z.string(), job: z.unknown().optional() }) }),
]);
export type Response = { ok: true; result: unknown } | { ok: false; error: ErrorBody };
