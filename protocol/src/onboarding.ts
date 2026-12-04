import { z } from "zod";
import { LoadoutStatus, Tool } from "./loadout.ts";

/** Local setup status. No login or connection credential is returned. */
export const SetupStatus = z.object({ loadout: LoadoutStatus });
export type SetupStatus = z.infer<typeof SetupStatus>;
export const SetupState = z.object({
  agent: z.string().uuid(),
  stage: z.enum(["check-tools", "pair", "loadout", "test", "skill", "ready"]),
  worker: Tool.optional(),
  job: z.string().min(1).optional(),
});
export type SetupState = z.infer<typeof SetupState>;
