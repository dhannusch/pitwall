import { z } from "zod";
import {
  ItemKey,
  LoadoutSummary as Loadout,
  LoadoutMcpServer,
  LoadoutStatus,
  MAX_INSTRUCTIONS,
  SkillName,
  Tool,
  type ClaudePermissions,
  type CodexPermissions,
  type ItemState,
  type ItemStatus,
  type SkillSummary as LoadoutSkill,
  type ToolProbe,
} from "@pitwall/protocol";
import { diffSummary, lineDiff, type DiffLine } from "./diff.ts";

const DaemonRef = z.string().min(1).max(100);

/** A loadout as the page edits it. The dashboard sets the revision when it saves. */
export const LoadoutBody = Loadout.omit({ revision: true });
export type LoadoutBody = z.infer<typeof LoadoutBody>;

/** The page's unsaved state: the revision it started from, the loadout it would save, and the edited items to overwrite. */
export const Draft = z.object({ base: z.int().nonnegative(), loadout: LoadoutBody, restore: z.array(ItemKey).max(32) });
export type Draft = z.infer<typeof Draft>;

export const SaveRequest = Draft.extend({ daemon: DaemonRef });
export const ResolveRequest = z.object({ daemon: DaemonRef, url: z.string().trim().min(1, "Paste a GitHub folder URL.").max(500) });

export const DefaultField = z.enum(["model", "effort", "permissions"]);
export type DefaultField = z.infer<typeof DefaultField>;

/** One change the owner makes on the page. The server applies it to the draft and renders the result. */
export const Edit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("instructions"), text: z.string().max(MAX_INSTRUCTIONS + 2000) }),
  z.object({ op: z.literal("keep"), tool: Tool }),
  z.object({ op: z.literal("restore"), item: ItemKey }),
  z.object({ op: z.literal("add-skill"), request: z.uuid() }),
  z.object({ op: z.literal("remove-skill"), name: SkillName }),
  z.object({ op: z.literal("add-server"), name: z.string().max(200), command: z.string().max(2000), args: z.string().max(300_000) }),
  z.object({ op: z.literal("remove-server"), name: z.string().max(100) }),
  z.object({ op: z.literal("default"), tool: Tool, field: DefaultField, value: z.string().max(64) }),
  z.object({ op: z.literal("undo"), row: z.string().max(100) }),
]);
export type Edit = z.infer<typeof Edit>;

export const ViewRequest = z.object({ daemon: DaemonRef, draft: Draft.optional(), edit: Edit.optional() });

/** What the Owner object reports for one computer, parsed at the page boundary. */
export const LoadoutState = z.object({
  daemons: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })),
  daemon: z.string().nullable(),
  saved: z.object({ loadout: Loadout, restore: z.array(ItemKey), savedAt: z.number() }).nullable(),
  status: LoadoutStatus.nullable(),
  running: z.int().nonnegative(),
  /** Running Pitwall jobs per tool. A tool update waits for these. */
  busy: z.partialRecord(Tool, z.int().nonnegative()).default({}),
});
export type LoadoutState = z.infer<typeof LoadoutState>;

export const bodyOf = ({ revision: _, ...body }: Loadout): LoadoutBody => body;

// ---- the draft --------------------------------------------------------------------

export type EditContext = { saved: Loadout; status: LoadoutStatus | null; resolved?: LoadoutSkill };
export type Edited = { ok: true; draft: Draft } | { ok: false; error: string };

const without = (items: readonly ItemKey[], drop: ItemKey) => items.filter((item) => item !== drop);
const putBack = <T extends { name: string }>(items: readonly T[], name: string, saved: T | undefined) =>
  saved ? [...items.filter((item) => item.name !== name), saved] : items.filter((item) => item.name !== name);

/** Applies one edit to the draft. The result is parsed with the protocol schema, so a draft is always saveable. */
export function applyEdit(draft: Draft, edit: Edit, { saved, status, resolved }: EditContext): Edited {
  const loadout = draft.loadout;
  const next = (change: Partial<Record<keyof LoadoutBody, unknown>>, restore = draft.restore): Edited => {
    const parsed = Draft.safeParse({ base: draft.base, loadout: { ...loadout, ...change }, restore: [...new Set(restore)] });
    return parsed.success ? { ok: true, draft: parsed.data } : { ok: false, error: parsed.error.issues[0]?.message ?? "That change isn't valid." };
  };
  switch (edit.op) {
    case "instructions": {
      const text = edit.text.replace(/\r\n?/g, "\n");
      if (text.length > MAX_INSTRUCTIONS) return { ok: false, error: `Instructions can be up to ${MAX_INSTRUCTIONS.toLocaleString("en-US")} characters.` };
      return next({ instructions: text });
    }
    case "keep": {
      const edited = status?.items.find((i) => i.item === "instructions" && i.tool === edit.tool && i.state === "edited");
      if (edited?.text === undefined) return { ok: false, error: "That file has no edits to keep." };
      return next({ instructions: edited.text }, without(draft.restore, "instructions"));
    }
    case "restore":
      return next({}, [...draft.restore, edit.item]);
    case "add-skill":
      if (!resolved) return { ok: false, error: "That skill isn't pinned yet. Try again." };
      return next({ skills: [...loadout.skills.filter((s) => s.name !== resolved.name), resolved] }, without(draft.restore, `skill:${resolved.name}`));
    case "remove-skill":
      return next({ skills: loadout.skills.filter((s) => s.name !== edit.name) }, without(draft.restore, `skill:${edit.name}`));
    case "add-server": {
      const name = edit.name.trim(), command = edit.command.trim();
      if (name === "") return { ok: false, error: "Name the server." };
      if (command === "") return { ok: false, error: "Name the executable to run." };
      const args = edit.args.split(/\r?\n/).map((arg) => arg.trim()).filter((arg) => arg !== "");
      const server = LoadoutMcpServer.safeParse({ name, command, args });
      if (!server.success) return { ok: false, error: server.error.issues[0]?.message ?? "That server isn't valid." };
      if (loadout.mcpServers.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `A server named ${name} is already in the loadout.` };
      return next({ mcpServers: [...loadout.mcpServers, server.data] });
    }
    case "remove-server":
      return next({ mcpServers: loadout.mcpServers.filter((s) => s.name !== edit.name) });
    case "default": {
      const tool = { ...loadout.defaults[edit.tool], [edit.field]: edit.value === "" ? undefined : edit.value };
      return next({ defaults: { ...loadout.defaults, [edit.tool]: tool } });
    }
    case "undo": {
      const [kind, name = ""] = edit.row.split(/:(.*)/s);
      if (edit.row === "instructions") return next({ instructions: saved.instructions }, without(draft.restore, "instructions"));
      if (kind === "skill") return next({ skills: putBack(loadout.skills, name, saved.skills.find((s) => s.name === name)) }, without(draft.restore, `skill:${name}`));
      if (kind === "server") return next({ mcpServers: putBack(loadout.mcpServers, name, saved.mcpServers.find((s) => s.name === name)) });
      const field = DefaultField.safeParse(name);
      if (kind !== "default" || !field.success) return { ok: false, error: "Nothing to undo there." };
      const reset = (tool: Tool) => ({ ...loadout.defaults[tool], [field.data]: saved.defaults[tool][field.data] });
      return next({ defaults: { claude: reset("claude"), codex: reset("codex") } });
    }
  }
}

// ---- the view -----------------------------------------------------------------------

export type Tone = "ok" | "warn" | "miss" | "pend" | "busy" | "idle";

/** Every state a cell can show. A save counts the cells it would write as "Install on save". */
export const cellKinds = {
  synced: { label: "In sync", tone: "ok", count: "synced" },
  edited: { label: "Edited here", tone: "warn", count: "edited" },
  missing: { label: "Not installed", tone: "miss", count: "install" },
  failed: { label: "Failed", tone: "miss", count: "install" },
  applying: { label: "Installing", tone: "busy", count: null },
  install: { label: "Will install", tone: "pend", count: "install" },
  update: { label: "Will update", tone: "pend", count: "install" },
  remove: { label: "Will remove", tone: "pend", count: null },
  builtin: { label: "Every job", tone: "idle", count: null },
  unset: { label: "Not set", tone: "idle", count: null },
  waiting: { label: "Not reported", tone: "idle", count: null },
} as const satisfies Record<string, { label: string; tone: Tone; count: "synced" | "edited" | "install" | null }>;
export type CellKind = keyof typeof cellKinds;

const reportedKind: Record<ItemState, CellKind> = { synced: "synced", edited: "edited", missing: "missing", applying: "applying", failed: "failed" };

export type Cell = { tool: Tool; label: string; tone: Tone; detail: string; mono: boolean; kind: CellKind | "value" };
export type Change = "add" | "update" | "remove" | null;
export type EditorKey = "instructions" | "skill" | "server" | DefaultField;
export type Action = { label: string; name: string; edit: Edit } | { label: string; name: string; open: EditorKey };
export type Drift = { tool: Tool; file: string; note: string; diff: DiffLine[] | null; keep: Edit | null; restore: { label: string; edit: Edit } };
export type Picker = { tool: Tool; field: DefaultField; value: string; choices: { value: string; label: string }[] };
export type Row = {
  key: string; name: string; mono: boolean; meta: string | null; about: string;
  cells: Record<Tool, Cell>; change: Change; actions: Action[]; drift: Drift[]; pickers: Picker[]; editor: EditorKey | null;
};
export type Group = { id: "instructions" | "skills" | "servers" | "defaults"; title: string; count: number; add: Action | null; rows: Row[] };

export type LoadoutInput = {
  daemons: { id: string; name: string; connected: boolean }[];
  daemon: string;
  saved: Loadout;
  restore: ItemKey[];
  savedAt: number | null;
  status: LoadoutStatus | null;
  draft: Draft;
  running: number;
  now: number;
};

export type LoadoutView = {
  daemons: LoadoutInput["daemons"];
  computer: { id: string; name: string; connected: boolean };
  checkedAt: Date | null;
  notices: { tone: Tone; text: string }[];
  tools: Record<Tool, { name: string; chip: string; version: string | null }>;
  counts: { synced: number; edited: number; install: number };
  groups: Group[];
  instructions: string;
  changed: boolean;
  /** `shown` is false when there is nothing to save or apply, so the bar never covers the page for nothing. */
  bar: { scope: string; label: string; disabled: boolean; busy: boolean; shown: boolean };
  draft: Draft;
};

export const tools = ["claude", "codex"] as const satisfies readonly Tool[];
export const toolNames: Record<Tool, string> = { claude: "Claude Code", codex: "Codex" };
export const chips: Record<Tool, string> = { claude: "CC", codex: "CX" };
const instructionFiles: Record<Tool, string> = { claude: "CLAUDE.md", codex: "AGENTS.md" };
const serverFlags: Record<Tool, string> = { claude: "--mcp-config, per job", codex: "mcp_servers, per job" };

/** Each tool enforces its own permissions, so each choice says what that tool does. */
export const permissions = {
  claude: {
    bypass: { label: "Bypass permissions", detail: "Any tool runs without asking. No sandbox." },
    "read-only": { label: "Read only", detail: "Permission checks on. Claude Code denies tools that need approval." },
  },
  codex: {
    "workspace-write": { label: "Workspace write", detail: "Edits and commands in the job folder and its git folders." },
    "read-only": { label: "Read only", detail: "The Codex sandbox blocks writes." },
    "full-access": { label: "Full access", detail: "No sandbox." },
  },
} as const satisfies { claude: Record<ClaudePermissions, { label: string; detail: string }>; codex: Record<CodexPermissions, { label: string; detail: string }> };

const effortLabels: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortLabel = (effort: string) => effortLabels[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);

const sameSkill = (a: LoadoutSkill, b: LoadoutSkill) =>
  a.digest === b.digest && ("commit" in a.source && "commit" in b.source
    ? a.source.commit === b.source.commit && a.source.repo === b.source.repo && a.source.path === b.source.path
    : "grant" in a.source && "grant" in b.source && a.source.grant === b.source.grant && a.source.agent === b.source.agent);
const sameServer = (a: LoadoutMcpServer, b: LoadoutMcpServer) =>
  a.command === b.command && a.args.length === b.args.length && a.args.every((arg, i) => arg === b.args[i]);
const changeOf = (inSaved: boolean, inDraft: boolean, same: boolean): Change =>
  inDraft && !inSaved ? "add" : inSaved && !inDraft ? "remove" : inSaved && !same ? "update" : null;
const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const quote = (arg: string) => (/^[^\s"'\\]+$/.test(arg) ? arg : JSON.stringify(arg));

export function scopeLine(running: number): string {
  if (running === 0) return "Applies to new jobs. No jobs are running.";
  return `Applies to new jobs. ${running} running ${running === 1 ? "job keeps its" : "jobs keep their"} setup.`;
}

const cell = (tool: Tool, kind: CellKind, detail: string, mono: boolean): Cell => ({ tool, kind, label: cellKinds[kind].label, tone: cellKinds[kind].tone, detail, mono });

type FileItem = { key: ItemKey; inSaved: boolean; inDraft: boolean; same: boolean; planned: (tool: Tool) => string; draftText?: string };
type Facts = { reported: (key: ItemKey, tool: Tool) => ItemStatus | undefined; draftRestore: Set<ItemKey>; savedRestore: Set<ItemKey>; applying: boolean };

/** The state of one file item on one tool: the draft's change first, then what the daemon reported. */
function fileKind(item: FileItem, reported: ItemStatus | undefined, facts: Facts): CellKind {
  if (!item.inDraft) return item.inSaved ? "remove" : "unset";
  if (!item.inSaved) return "install";
  if (reported?.state === "edited") {
    if (facts.draftRestore.has(item.key) || (!item.same && reported.text === item.draftText)) return "update";
    return facts.applying && facts.savedRestore.has(item.key) ? "applying" : "edited";
  }
  if (!item.same) return "update";
  if (reported === undefined) return facts.applying ? "applying" : "waiting";
  if (facts.applying && (reported.state === "missing" || reported.state === "failed")) return "applying";
  return reportedKind[reported.state];
}

function fileCell(tool: Tool, item: FileItem, facts: Facts): Cell {
  const reported = facts.reported(item.key, tool);
  const kind = fileKind(item, reported, facts);
  if (kind === "unset") return cell(tool, kind, "No file written", false);
  if (kind === "waiting") return cell(tool, kind, "Waiting for this computer", false);
  if (kind === "failed" && reported?.detail) return cell(tool, kind, reported.detail, false);
  const planned = kind === "install" || kind === "update" || !reported;
  return cell(tool, kind, planned ? item.planned(tool) : reported.path, true);
}

const fileChange = (item: FileItem, facts: Facts): Change =>
  changeOf(item.inSaved, item.inDraft, item.same) ?? (facts.draftRestore.has(item.key) ? "update" : null);

function rowActions(key: string, name: string, change: Change, remove: Edit): Action[] {
  if (change === null) return [{ label: "Remove", name: `Remove ${name}`, edit: remove }];
  if (change === "add") return [{ label: "Remove", name: `Remove ${name}`, edit: { op: "undo", row: key } }];
  return [{ label: "Undo", name: `Undo the change to ${name}`, edit: { op: "undo", row: key } }];
}

function resolvedValue(probe: ToolProbe | undefined, field: "model" | "effort") {
  const resolved = probe?.[field];
  return resolved ? { label: resolved.value, from: resolved.from } : { label: "Tool default", from: "Not reported yet" };
}

function defaultsRows(input: LoadoutInput, probes: Partial<Record<Tool, ToolProbe>>): Row[] {
  const draft = input.draft.loadout.defaults, saved = input.saved.defaults;
  const modelLabel = (tool: Tool, id: string) => probes[tool]?.models.find((m) => m.id === id)?.label ?? id;
  const efforts = (tool: Tool) => {
    const model = draft[tool].model;
    const models = probes[tool]?.models ?? [];
    const pool = model ? models.filter((m) => m.id === model) : models;
    return [...new Set(pool.flatMap((m) => m.efforts))];
  };
  const withCurrent = (choices: { value: string; label: string }[], value: string, label: string) =>
    value === "" || choices.some((c) => c.value === value) ? choices : [...choices, { value, label }];
  const fields: Record<DefaultField, { name: string; about: string; cell: (tool: Tool) => Omit<Cell, "tone" | "kind" | "tool">; picker: (tool: Tool) => Picker }> = {
    model: {
      name: "Model",
      about: "Used when the hiring agent names none.",
      cell: (tool) => {
        const set = draft[tool].model;
        const resolved = resolvedValue(probes[tool], "model");
        return set ? { label: modelLabel(tool, set), detail: "Set in Loadout", mono: false } : { label: resolved.label, detail: resolved.from, mono: false };
      },
      picker: (tool) => {
        const value = draft[tool].model ?? "";
        const choices = [{ value: "", label: `Tool default (${resolvedValue(probes[tool], "model").label})` }, ...(probes[tool]?.models ?? []).map((m) => ({ value: m.id, label: m.label }))];
        return { tool, field: "model", value, choices: withCurrent(choices, value, value) };
      },
    },
    effort: {
      name: "Effort",
      about: "How hard each turn thinks, when the hiring agent names none.",
      cell: (tool) => {
        const set = draft[tool].effort;
        const model = draft[tool].model === undefined ? undefined : probes[tool]?.models.find((m) => m.id === draft[tool].model);
        // A job on a model without effort levels gets none, whatever the default says.
        if (model && model.efforts.length === 0) return { label: "None", detail: `${model.label} takes no effort`, mono: false };
        const resolved = resolvedValue(probes[tool], "effort");
        return set ? { label: effortLabel(set), detail: "Set in Loadout", mono: false } : { label: resolved.label, detail: resolved.from, mono: false };
      },
      picker: (tool) => {
        const value = draft[tool].effort ?? "";
        const choices = [{ value: "", label: `Tool default (${resolvedValue(probes[tool], "effort").label})` }, ...efforts(tool).map((e) => ({ value: e, label: effortLabel(e) }))];
        return { tool, field: "effort", value, choices: withCurrent(choices, value, effortLabel(value)) };
      },
    },
    permissions: {
      name: "Permissions",
      about: "Each tool enforces its own.",
      cell: (tool) => {
        const choice = tool === "claude" ? permissions.claude[draft.claude.permissions] : permissions.codex[draft.codex.permissions];
        return { label: choice.label, detail: choice.detail, mono: false };
      },
      picker: (tool) => ({
        tool, field: "permissions", value: draft[tool].permissions,
        choices: Object.entries(permissions[tool]).map(([value, choice]) => ({ value, label: choice.label })),
      }),
    },
  };
  return DefaultField.options.map((field) => {
    const differs = (tool: Tool) => draft[tool][field] !== saved[tool][field];
    const change: Change = tools.some(differs) ? "update" : null;
    const cells = Object.fromEntries(tools.map((tool) => {
      const shown = fields[field].cell(tool);
      const unset = field !== "permissions" && draft[tool][field] === undefined && !probes[tool]?.[field as "model" | "effort"];
      return [tool, { ...shown, tool, kind: "value", tone: differs(tool) ? "pend" : unset ? "idle" : "ok" } satisfies Cell];
    })) as Record<Tool, Cell>;
    const name = fields[field].name;
    const actions: Action[] = [{ label: "Change", name: `Change ${name.toLowerCase()}`, open: field }];
    if (change) actions.push({ label: "Undo", name: `Undo the change to ${name.toLowerCase()}`, edit: { op: "undo", row: `default:${field}` } });
    return { key: `default:${field}`, name, mono: false, meta: null, about: fields[field].about, cells, change, actions, drift: [], pickers: tools.map(fields[field].picker), editor: field };
  });
}

/** Rows, cells and counts for one computer: the saved loadout, the page's draft, and what the daemon reported. */
export function viewLoadout(input: LoadoutInput): LoadoutView {
  const { saved, draft, status } = input;
  const computer = input.daemons.find((d) => d.id === input.daemon) ?? { id: input.daemon, name: "This computer", connected: false };
  const pendingApply = saved.revision > 0 && (status === null || status.applied < saved.revision);
  const recentSave = input.savedAt !== null && input.now - input.savedAt < 30_000;
  const applying = computer.connected && pendingApply && (status?.progress !== undefined || recentSave);
  const facts: Facts = {
    reported: (key, tool) => status?.items.find((i) => i.item === key && i.tool === tool),
    draftRestore: new Set(draft.restore),
    savedRestore: new Set(input.restore),
    applying,
  };
  const probes: Partial<Record<Tool, ToolProbe>> = status?.tools ?? {};

  const text = draft.loadout.instructions;
  const instructionsItem: FileItem = {
    key: "instructions", inSaved: saved.instructions !== "", inDraft: text !== "", same: text === saved.instructions, draftText: text,
    planned: (tool) => facts.reported("instructions", tool)?.path ?? instructionFiles[tool],
  };
  const instructionsChange = fileChange(instructionsItem, facts);
  const instructionsCells = { claude: fileCell("claude", instructionsItem, facts), codex: fileCell("codex", instructionsItem, facts) };
  const lines = lineCount(text);
  const instructionsRow: Row = {
    key: "instructions", name: "Shared instructions", mono: false, meta: lines ? plural(lines, "line", "lines") : "Empty",
    about: "One text, written to both tools.", cells: instructionsCells, change: instructionsChange,
    actions: [{ label: "Edit", name: "Edit shared instructions", open: "instructions" },
      ...(instructionsChange ? [{ label: "Undo", name: "Undo the change to shared instructions", edit: { op: "undo", row: "instructions" } } satisfies Action] : [])],
    drift: tools.flatMap((tool): Drift[] => {
      const reported = facts.reported("instructions", tool);
      if (instructionsCells[tool].kind !== "edited" || reported?.text === undefined) return [];
      const diff = lineDiff(saved.instructions, reported.text);
      const other = tools.find((t) => t !== tool)!;
      const otherNote = instructionsCells[other].kind === "synced" ? ` ${toolNames[other]} still has the saved text.` : "";
      return [{ tool, file: instructionFiles[tool], note: `was edited on this computer. ${diffSummary(diff)}.${otherNote}`, diff,
        keep: { op: "keep", tool }, restore: { label: "Restore saved text", edit: { op: "restore", item: "instructions" } } }];
    }),
    pickers: [], editor: "instructions",
  };

  const savedSkills = new Map(saved.skills.map((s) => [s.name, s]));
  const draftSkills = new Map(draft.loadout.skills.map((s) => [s.name, s]));
  const skillRows = [...new Set([...savedSkills.keys(), ...draftSkills.keys()])].map((name): Row => {
    const was = savedSkills.get(name), now = draftSkills.get(name);
    const skill = (now ?? was)!;
    const key: ItemKey = `skill:${name}`;
    const item: FileItem = { key, inSaved: was !== undefined, inDraft: now !== undefined, same: !was || !now || sameSkill(was, now),
      planned: (tool) => (now ? `pinned ${"commit" in now.source ? now.source.commit.slice(0, 7) : now.digest.slice(0, 12)}` : facts.reported(key, tool)?.path ?? name) };
    const cells = { claude: fileCell("claude", item, facts), codex: fileCell("codex", item, facts) };
    const change = fileChange(item, facts);
    return {
      key, name, mono: true, meta: "repo" in skill.source ? `${skill.source.repo}@${skill.source.commit.slice(0, 7)}`
        : `${skill.source.agent} · created ${skill.source.created} · ${skill.digest.slice(0, 12)}`, about: skill.description || "No description.",
      cells, change, actions: rowActions(key, `skill ${name}`, change, { op: "remove-skill", name }), pickers: [], editor: null,
      drift: tools.flatMap((tool): Drift[] => cells[tool].kind !== "edited" ? [] : [{
        tool, file: cells[tool].detail, note: "was changed on this computer. Jobs use it as it is until you restore the pinned package.",
        diff: null, keep: null, restore: { label: "Restore pinned package", edit: { op: "restore", item: key } },
      }]),
    };
  });

  const savedServers = new Map(saved.mcpServers.map((s) => [s.name, s]));
  const draftServers = new Map(draft.loadout.mcpServers.map((s) => [s.name, s]));
  const serverRows = [...new Set([...savedServers.keys(), ...draftServers.keys()])].map((name): Row => {
    const was = savedServers.get(name), now = draftServers.get(name);
    const server = (now ?? was)!;
    const change = changeOf(was !== undefined, now !== undefined, !was || !now || sameServer(was, now));
    // A server has no files. New jobs get it as soon as the computer accepts the revision.
    const accepted = status !== null && status.revision >= saved.revision;
    const kind: CellKind = change === "add" ? "install" : change ?? (accepted ? "synced" : applying ? "applying" : "waiting");
    const cells = Object.fromEntries(tools.map((tool) => [tool, kind === "waiting" ? cell(tool, kind, "Waiting for this computer", false) : cell(tool, kind, serverFlags[tool], true)])) as Record<Tool, Cell>;
    return {
      key: `server:${name}`, name, mono: true, meta: server.command, about: server.args.map(quote).join(" ") || "No arguments.",
      cells, change, actions: rowActions(`server:${name}`, `server ${name}`, change, { op: "remove-server", name }), drift: [], pickers: [], editor: null,
    };
  });
  const bridge: Row = {
    key: "server:pitwall-bridge", name: "pitwall-bridge", mono: true, meta: "built in", about: "ask and note, added to every job.",
    cells: { claude: cell("claude", "builtin", "per-job server", false), codex: cell("codex", "builtin", "per-job server", false) },
    change: null, actions: [], drift: [], pickers: [], editor: null,
  };

  const groups: Group[] = [
    { id: "instructions", title: "Instructions", count: 1, add: null, rows: [instructionsRow] },
    { id: "skills", title: "Skills", count: draft.loadout.skills.length, add: { label: "Add skill", name: "Add skill", open: "skill" }, rows: skillRows },
    { id: "servers", title: "MCP servers", count: draft.loadout.mcpServers.length + 1, add: { label: "Add server", name: "Add MCP server", open: "server" }, rows: [...serverRows, bridge] },
    { id: "defaults", title: "Defaults for new jobs", count: 3, add: null, rows: defaultsRows(input, probes) },
  ];

  const counts = { synced: 0, edited: 0, install: 0 };
  for (const row of groups.filter((g) => g.id !== "defaults").flatMap((g) => g.rows)) {
    for (const tool of tools) {
      const kind = row.cells[tool].kind;
      const counted = kind === "value" ? null : cellKinds[kind].count;
      if (counted) counts[counted]++;
    }
  }
  const changed = groups.some((g) => g.rows.some((r) => r.change !== null)) || draft.restore.length > 0;
  const progress = status?.progress;
  const pending = changed || counts.install > 0;
  const bar = !computer.connected
    ? { scope: `${computer.name} is offline. You can save when it reconnects.`, label: "Save and apply", disabled: true, busy: false, shown: changed }
    : applying
      ? { scope: scopeLine(input.running), label: progress ? `Applying ${progress.done} of ${progress.total}` : "Applying", disabled: true, busy: true, shown: true }
      : pending
        ? { scope: scopeLine(input.running), label: "Save and apply", disabled: false, busy: false, shown: true }
        : { scope: scopeLine(input.running), label: "Up to date", disabled: true, busy: false, shown: false };

  const notices: LoadoutView["notices"] = [];
  if (!computer.connected) notices.push({ tone: "warn", text: `${computer.name} is offline. Showing what it last reported.` });
  if (status?.error) notices.push({ tone: "miss", text: `The last apply stopped: ${status.error}` });

  return {
    daemons: input.daemons, computer, checkedAt: status?.checkedAt ?? null, notices,
    tools: Object.fromEntries(tools.map((tool) => [tool, { name: toolNames[tool], chip: chips[tool], version: probes[tool]?.version ?? null }])) as LoadoutView["tools"],
    counts, groups, instructions: text, changed, bar, draft,
  };
}
