import { z } from "zod";

export const Tool = z.enum(["claude", "codex"]);
export type Tool = z.infer<typeof Tool>;
