import { RemoteRequest, RemoteResult } from "./remote.ts";
import { z } from "zod";
import { ItemKey, Loadout, LoadoutStatus, Resolution } from "./loadout.ts";
import { GithubLogin, LoginFlow, LoginEnvelope, LoginTarget, deviceUrls } from "./login.ts";
import { DaemonId, Event, Job, JobId, Message, Worker } from "./model.ts";
import { Features, PublishOutcome } from "./publish.ts";

import { ToolUpdateAction } from "./tool-updates.ts";

// A live link gets a close code. After a failed upgrade, HEAD /link
// distinguishes a rejected key from an unavailable dashboard.
export const DAEMON_KEY_REVOKED = 4001;
export const DAEMON_KEY_HEADER = "Pitwall-Key";

const seq = z.int().positive();

const Ack = z.object({ type: z.literal("ack"), upTo: z.int().nonnegative() });

export const DaemonMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    seq,
    daemonId: DaemonId,
    version: z.string(),
    workers: z.array(Worker),
    capabilities: z.array(z.enum(["claude-browser-login"])).max(1).optional(),
    // Older dashboards drop this field, so new features are announced here, not in `capabilities`.
    features: Features.optional(),
  }),
  z.object({ type: z.literal("worker.update"), seq, worker: Worker }),
  z.object({ type: z.literal("job.upsert"), seq, job: Job, historical: z.literal(true).optional() }),
  z.object({ type: z.literal("message.append"), seq, message: Message }),
  z.object({ type: z.literal("event.append"), seq, event: Event }),
  z.object({ type: z.literal("transcript.chunk"), seq, job: JobId, text: z.string() }),
  z.object({ type: z.literal("loadout.status"), seq, status: LoadoutStatus }),
  z.object({ type: z.literal("loadout.request"), seq, request: z.uuid() }),
  z.object({ type: z.literal("loadout.resolved"), seq, request: z.uuid(), result: Resolution }),
  z.object({ type: z.literal("login.flow"), seq, tool: LoginTarget, flow: LoginFlow }).refine(message =>
    message.tool === "claude" ? message.flow.state !== "waiting" : !["browser", "completing"].includes(message.flow.state),
    "Sign-in method does not match the tool").refine(message =>
    message.flow.state !== "waiting" || message.flow.url === deviceUrls[message.tool],
    "Sign-in page does not match the tool"),
  // Sent at start and whenever it changes. Its presence also tells the dashboard this daemon can sign in to GitHub.
  // An older dashboard drops it as unreadable and still acks its seq, so the link keeps going.
  z.object({ type: z.literal("integration.update"), seq, name: z.literal("github"), login: GithubLogin }),
  z.object({ type: z.literal("remote.result"), seq, request: z.uuid(), result: RemoteResult }),
  z.object({ type: z.literal("publish.result"), seq, request: z.uuid(), job: JobId, result: PublishOutcome }),
  Ack,
]);
export type DaemonMessage = z.infer<typeof DaemonMessage>;

export const DashboardMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("job.stop"), seq, job: JobId }),
  z.object({ type: z.literal("transcript.open"), seq, job: JobId, stream: z.string().uuid().optional() }),
  z.object({ type: z.literal("transcript.close"), seq, job: JobId, stream: z.string().uuid().optional() }),
  // `restore` names edited items the owner chose to overwrite with the saved loadout.
  z.object({ type: z.literal("loadout.apply"), seq, loadout: Loadout, restore: z.array(ItemKey).max(32).default([]) }),
  z.object({ type: z.literal("loadout.snapshot"), seq, request: z.uuid(), loadout: Loadout }),
  z.object({ type: z.literal("loadout.resolve"), seq, request: z.uuid(), url: z.string().max(500) }),
  // `login.check` follows the owner's "I signed in", so a login found on the computer counts as working.
  z.object({ type: z.literal("login.start"), seq, tool: LoginTarget, flow: z.uuid() }),
  z.object({ type: z.literal("login.cancel"), seq, tool: LoginTarget, flow: z.uuid() }),
  z.object({ type: z.literal("login.check"), seq, tool: LoginTarget }),
  // Sent directly on a live link, never enqueued or replayed.
  z.object({ type: z.literal("login.complete"), seq, tool: z.literal("claude"), flow: z.uuid(), envelope: LoginEnvelope }),
  z.object({ type: z.literal("remote.request"), seq, request: z.uuid(), agent: z.string().min(1).max(100), command: RemoteRequest }),
  // Older daemons drop this, so the dashboard sends it only to a daemon whose `hello` lists the publish feature.
  z.object({ type: z.literal("job.publish"), seq, job: JobId, request: z.uuid() }),
  z.object({ type: z.literal("tool.update"), seq, command: ToolUpdateAction }),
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
