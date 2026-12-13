import { z } from "zod";
import { Tool } from "./tool.ts";

export const ReleaseVersion = z.string().max(48).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const Availability = {
  current: ReleaseVersion,
  latest: ReleaseVersion,
  method: z.enum(["npm", "native", "homebrew", "unknown"]),
  command: z.string().max(120).optional(),
  canUpdate: z.boolean(),
};

export const ToolUpdate = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available"), ...Availability }),
  z.object({ state: z.literal("queued"), ...Availability }),
  z.object({ state: z.literal("updating"), ...Availability }),
  z.object({ state: z.literal("failed"), ...Availability, summary: z.string().max(240) }),
  z.object({ state: z.literal("updated"), current: ReleaseVersion, summary: z.string().max(240) }),
]);
export type ToolUpdate = z.infer<typeof ToolUpdate>;

export const ToolUpdates = z.object({ automatic: z.boolean(), tools: z.partialRecord(Tool, ToolUpdate) });
export type ToolUpdates = z.infer<typeof ToolUpdates>;

export const ToolUpdateAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("update"), tool: Tool, current: ReleaseVersion, latest: ReleaseVersion }),
  z.strictObject({ action: z.literal("automatic"), enabled: z.boolean() }),
]);
export type ToolUpdateAction = z.infer<typeof ToolUpdateAction>;
