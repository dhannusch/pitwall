import { z } from "zod";
import { ToolUpdates } from "./tool-updates.ts";
import { AuthoredBy, AuthoredFiles, validSkill } from "./authored.ts";
import { Tool } from "./tool.ts";

export { Tool };

const isoDate = z.iso.datetime().transform((s) => new Date(s));
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const unique = <T>(key: (item: T) => string) => (items: readonly T[]) => new Set(items.map(key)).size === items.length;

// Names become folder names, flag values and config keys, so each keeps to a small alphabet.
export const SkillName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use lowercase letters, digits and dashes.");
export const McpName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/, "Use letters, digits, dashes and underscores.")
  .refine((name) => name.toLowerCase() !== "pitwall", "pitwall is the built-in bridge.");
export const ModelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/);
export const EffortName = z.string().regex(/^[a-z]{1,16}$/);

/** A folder at one commit of a public GitHub repo. */
export const SkillSource = z.object({
  repo: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
  path: z
    .string()
    .max(400)
    .regex(/^$|^[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/)
    .refine((path) => !path.split("/").some((part) => part === "." || part === ".."), "No . or .. in the path."),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
});
export type SkillSource = z.infer<typeof SkillSource>;

export const GithubSkill = z.object({
  name: SkillName,
  description: z.string().max(1024),
  source: SkillSource,
  /** sha256 over the package's file list and contents. The daemon checks it again on install. */
  digest: sha256,
  files: z.int().min(1),
  bytes: z.int().nonnegative(),
});
export type GithubSkill = z.infer<typeof GithubSkill>;
export const SkillSummary = GithubSkill.extend({ source: z.union([SkillSource, AuthoredBy]) });
export type SkillSummary = z.infer<typeof SkillSummary>;
export const LoadoutSkill = GithubSkill.extend({ source: z.union([SkillSource, AuthoredBy.extend(AuthoredFiles.shape)]) })
  .refine(skill => "repo" in skill.source || validSkill(skill.name, skill.source));
export type LoadoutSkill = z.infer<typeof LoadoutSkill>;

/** A local MCP server: an executable and its arguments. No shell string and no secrets. */
export const LoadoutMcpServer = z.object({
  name: McpName,
  command: z.string().min(1).max(1024).refine((s) => !/[\0\n\r]/.test(s), "One executable, on one line."),
  args: z.array(z.string().max(4096).refine((s) => !s.includes("\0"))).max(64),
});
export type LoadoutMcpServer = z.infer<typeof LoadoutMcpServer>;

/** Each tool enforces these itself, so they are named per tool rather than as one shared profile. */
export const ClaudePermissions = z.enum(["bypass", "read-only"]);
export const CodexPermissions = z.enum(["workspace-write", "read-only", "full-access"]);
export type ClaudePermissions = z.infer<typeof ClaudePermissions>;
export type CodexPermissions = z.infer<typeof CodexPermissions>;

/** An unset model or effort leaves the choice to the tool. */
export const LoadoutDefaults = z.object({
  claude: z.object({ model: ModelName.optional(), effort: EffortName.optional(), permissions: ClaudePermissions.default("read-only") }).prefault({}),
  codex: z.object({ model: ModelName.optional(), effort: EffortName.optional(), permissions: CodexPermissions }),
});
export type LoadoutDefaults = z.infer<typeof LoadoutDefaults>;

const defaultProfiles = LoadoutDefaults.parse({ codex: { permissions: "workspace-write" } });

export const MAX_SKILLS = 24;
export const MAX_INSTRUCTIONS = 32_000;

const skills = <T extends z.ZodType<{ name: string }>>(skill: T) =>
  z.array(skill).max(MAX_SKILLS).refine(unique((s: {name:string}) => s.name), "Skill names must differ.");

/** What the owner saved for one computer. The dashboard raises `revision` on every save. */
export const Loadout = z.object({
  revision: z.int().nonnegative(),
  instructions: z.string().max(MAX_INSTRUCTIONS),
  skills: skills(LoadoutSkill),
  mcpServers: z
    .array(LoadoutMcpServer)
    .max(16)
    .refine(unique((s: LoadoutMcpServer) => s.name.toLowerCase()), "Server names must differ."),
  defaults: LoadoutDefaults.prefault(defaultProfiles),
});
export type Loadout = z.infer<typeof Loadout>;

/** Browser drafts carry pins only. Authored files stay in the saved revision. */
export const LoadoutSummary = Loadout.extend({ skills: skills(SkillSummary) });
export type LoadoutSummary = z.infer<typeof LoadoutSummary>;

export const emptyLoadout: Loadout = {
  revision: 0,
  instructions: "",
  skills: [],
  mcpServers: [],
  defaults: defaultProfiles,
};

/** An item the daemon writes to disk and can find edited: the instructions, or one skill package. */
export type ItemKey = "instructions" | `skill:${string}`;
export const ItemKey = z.custom<ItemKey>(
  (value) => typeof value === "string" && /^(instructions|skill:[a-z0-9][a-z0-9-]{0,63})$/.test(value),
  "Expected instructions or skill:<name>.",
);

export const ItemState = z.enum(["synced", "edited", "missing", "applying", "failed"]);
export type ItemState = z.infer<typeof ItemState>;

/** One item as one tool sees it. `text` is an edited instructions file's current text, for the diff. */
export const ItemStatus = z.object({
  item: ItemKey,
  tool: Tool,
  state: ItemState,
  path: z.string().max(1024),
  detail: z.string().max(500).optional(),
  text: z.string().max(MAX_INSTRUCTIONS).optional(),
});
export type ItemStatus = z.infer<typeof ItemStatus>;

/** A value a job gets, and where it comes from: the loadout, the tool's own config, or the tool's default. */
export const Resolved = z.object({ value: z.string().max(100), from: z.string().max(100) });
export type Resolved = z.infer<typeof Resolved>;

/** What the daemon learned from one installed CLI without running a turn. */
export const ToolProbe = z.object({
  version: z.string().max(64).nullable(),
  model: Resolved.nullable(),
  effort: Resolved.nullable(),
  models: z
    .array(z.object({ id: ModelName, label: z.string().max(120), efforts: z.array(EffortName).max(8) }))
    .max(32),
});
export type ToolProbe = z.infer<typeof ToolProbe>;

export const LoadoutStatus = z.object({
  /** The newest revision the daemon accepted. */
  revision: z.int().nonnegative(),
  /** The newest revision it finished applying. Edited items stay paused and do not hold this back. */
  applied: z.int().nonnegative(),
  progress: z.object({ done: z.int().nonnegative(), total: z.int().nonnegative() }).optional(),
  error: z.string().max(500).optional(),
  checkedAt: isoDate,
  tools: z.object({ claude: ToolProbe, codex: ToolProbe }),
  toolUpdates: ToolUpdates.optional(),
  items: z.array(ItemStatus).max(128),
});
export type LoadoutStatus = z.infer<typeof LoadoutStatus>;

export const Resolution = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), skill: GithubSkill }),
  z.object({ ok: z.literal(false), error: z.string().max(500) }),
]);
export type Resolution = z.infer<typeof Resolution>;
