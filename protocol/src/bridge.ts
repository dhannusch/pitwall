import { UsageWarning } from "./usage.ts";
import { z } from "zod";
import { AgentId, JobId, MessageId } from "./model.ts";

export const BridgeCall = z.object({
  job: JobId,
  key: z.string().min(1),
  id: MessageId,
  kind: z.enum(["ask", "note"]),
  text: z.string().trim().min(1).max(64000),
});
export type BridgeCall = z.infer<typeof BridgeCall>;

const AgentHook = z.object({
  url: z.url({ protocol: /^https?$/ }),
  secret: z.string().min(16),
});
export const AgentHooks = z.preprocess(
  (input) => input !== null && typeof input === "object" && !Array.isArray(input) ? Object.entries(input) : null,
  z.array(z.tuple([AgentId, AgentHook])).transform((entries) => Object.fromEntries(entries)),
);
export type AgentHooks = z.infer<typeof AgentHooks>;

export const WebhookNotice = z.object({
  event: z.literal("pitwall.message"),
  usage_warning: UsageWarning.optional(),
  id: MessageId,
  job: JobId,
  agent: AgentId,
  kind: z.enum(["question", "note", "result"]),
  at: z.iso.datetime(),
});
export type WebhookNotice = z.infer<typeof WebhookNotice>;

export const McpRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
export const McpToolCall = z.discriminatedUnion("name", [
  z.object({ name: z.literal("ask"), arguments: z.object({ question: z.string().trim().min(1).max(64000) }) }),
  z.object({ name: z.literal("note"), arguments: z.object({ body: z.string().trim().min(1).max(64000) }) }),
]);
