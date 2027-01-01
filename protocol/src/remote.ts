import { z } from "zod";
import { AuthoredFiles, validSkill } from "./authored.ts";
import { SkillName } from "./loadout.ts";
import { AgentId } from "./model.ts";
import { JobTitle } from "./title.ts";

export const REMOTE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const text = z.string().trim().min(1).max(64_000);
const id = z.string().min(1).max(100);
const agent = z.string().trim().pipe(AgentId.max(100)).optional().describe("The calling bot's own stable agent ID, the same ID it registers with pitwall hooks set.");
export const RemoteRequestStatus = z.object({ request_id: z.uuid(), agent });

/** Handled by the dashboard. Only the folder resolution goes to the daemon. */
export const SkillRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("skills"), agent }),
  z.object({
    op: z.literal("add_skill"),
    url: z.url().max(500).regex(/^https:\/\/github\.com\/[^?#\s]+$/i, "Use a public GitHub folder URL."),
    agent,
  }),
  AuthoredFiles.extend({
    op: z.literal("create_skill"), name: SkillName, agent, replace: z.boolean().default(false),
  }).refine(input => validSkill(input.name, input)),
  z.object({ op: z.literal("remove_skill"), name: SkillName, agent }),
]);

/** Public connector operations. Internal bridge calls and login/configuration commands are excluded. */
export const RemoteRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("run"), task: text, title: JobTitle.optional().describe("A short human title for the owner's dashboard, under 80 characters, such as \"Fix flaky login test\". Pitwall derives one from the task's first sentence when omitted."), worker: z.enum(["claude", "codex", "auto"]).default("auto"), dir: z.string().min(1).max(4096).optional(), parent: id.optional(), agent }),
  z.object({ op: z.literal("status"), job: id.optional(), agent }),
  z.object({ op: z.literal("reply"), job: id, text, agent }),
  z.object({ op: z.literal("stop"), job: id, agent }),
  z.object({ op: z.literal("usage") }),
  z.object({ op: z.literal("inbox"), after: z.int().nonnegative().default(0), agent }),
  z.object({ op: z.literal("thread"), job: id, agent }),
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
