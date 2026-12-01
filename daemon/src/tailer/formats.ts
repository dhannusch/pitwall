import { basename } from "node:path";
import { z } from "zod";
import type { Event, WorkerLimit } from "@pitwall/protocol";
import { parseClaudeLine } from "../drivers/claude.ts";
import { toLimits } from "../drivers/codex.ts";

export type Tool = "claude" | "codex";

/** The two states a log can put an untracked job in. A turn is running, or the session is idle. */
export type Turn = "working" | "completed";

export type Activity = Pick<Event, "kind" | "line">;

/** What one log line says about its session. Every field is optional except `activity`. */
export type LineFacts = {
  at?: Date;
  /** A prompt the session was given. The first one becomes the job's task. */
  prompt?: string;
  dir?: string;
  requestedBy?: string;
  activity: Activity[];
  turn?: Turn;
  limits?: WorkerLimit[];
};

export type LogFormat = {
  /** Folder levels between the root and a log file. */
  depth: number;
  /** The session id a log file belongs to, or undefined when the file is not a session log. */
  sessionOf(file: string): string | undefined;
  read(raw: unknown): LineFacts;
};

const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300);

const dateOf = (value: string | undefined) => {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? undefined : new Date(at);
};

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

// Claude Code: ~/.claude/projects/<folder slug>/<session id>.jsonl. Subagent transcripts live one
// level deeper in <session id>/subagents/ and are left out: they are part of the parent's run, and
// the parent's log already records the call that started them.

const ClaudeLine = z.object({
  type: z.string(),
  timestamp: z.string().optional(),
  cwd: z.string().optional(),
  entrypoint: z.string().optional(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  message: z
    .object({ content: z.union([z.string(), z.array(z.unknown())]), stop_reason: z.string().nullish() })
    .optional(),
});
type ClaudeLine = z.output<typeof ClaudeLine>;

const TextBlock = z.object({ type: z.literal("text"), text: z.string() });
const isToolResult = (block: unknown) => z.object({ type: z.literal("tool_result") }).safeParse(block).success;

// Stop reasons that leave a turn open: a tool call follows, or the server paused the turn.
const midTurn = new Set(["tool_use", "pause_turn"]);
const interrupted = "[Request interrupted by user";
// Local slash commands write their output as user lines. No model turn follows them.
const commandOutput = "<local-command-";

function userText({ message }: ClaudeLine): string | undefined {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (content === undefined || content.some(isToolResult)) return undefined;
  const texts = content.flatMap((block) => TextBlock.safeParse(block).data?.text ?? []);
  return texts.length === 0 ? undefined : texts.join("\n");
}

function readClaudeUser(line: ClaudeLine): Partial<LineFacts> {
  const text = userText(line)?.trim();
  if (!text || text.startsWith(commandOutput)) return {};
  if (text.startsWith(interrupted)) return { turn: "completed", activity: [{ kind: "message", line: "interrupted" }] };
  return { prompt: text, activity: [{ kind: "message", line: `user: ${clip(text)}` }] };
}

function readClaudeAssistant(line: ClaudeLine, raw: unknown, at: Date): Partial<LineFacts> {
  const stop = line.message?.stop_reason;
  const activity = parseClaudeLine(raw, at).flatMap((event) =>
    event.type === "activity" ? [{ kind: event.kind, line: event.line }] : [],
  );
  return { activity, turn: stop == null || midTurn.has(stop) ? "working" : "completed" };
}

const claude: LogFormat = {
  depth: 2,
  sessionOf: (file) => new RegExp(`^(${uuid})\\.jsonl$`).exec(basename(file))?.[1],
  read(raw) {
    const parsed = ClaudeLine.safeParse(raw);
    if (!parsed.success) return { activity: [] };
    const line = parsed.data;
    const at = dateOf(line.timestamp);
    const base: LineFacts = { at, dir: line.cwd, requestedBy: line.entrypoint, activity: [] };
    if (line.isSidechain || line.isMeta || line.isCompactSummary) return base;
    if (line.type === "user") return { ...base, ...readClaudeUser(line) };
    if (line.type === "assistant") return { ...base, ...readClaudeAssistant(line, raw, at ?? new Date(0)) };
    return base;
  },
};

// Codex: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl, read from the
// `event_msg` lines. The `response_item` lines repeat the same turn as raw model input and output.

const CodexLine = z.object({ timestamp: z.string().optional(), type: z.string(), payload: z.unknown() });
const PayloadHead = z.object({ type: z.string() });

type Rule = (payload: unknown) => Partial<LineFacts>;
const rule =
  <S extends z.ZodType>(schema: S, map: (payload: z.output<S>) => Partial<LineFacts>): Rule =>
  (payload) => {
    const parsed = schema.safeParse(payload);
    return parsed.success ? map(parsed.data) : {};
  };

const Texts = z.array(z.object({ text: z.string() }));
const joined = (texts: z.output<typeof Texts>) => texts.map((t) => t.text).join("\n");

const itemRules: Readonly<Record<string, Rule>> = {
  UserMessage: rule(z.object({ content: Texts }), ({ content }) => {
    const text = joined(content).trim();
    return text ? { prompt: text, activity: [{ kind: "message", line: `user: ${clip(text)}` }] } : {};
  }),
  AgentMessage: rule(z.object({ content: Texts }), ({ content }) => ({
    activity: [{ kind: "message", line: clip(joined(content)) }],
  })),
  CommandExecution: rule(
    z.object({ command: z.union([z.string(), z.array(z.string())]), exit_code: z.number().nullish() }),
    ({ command, exit_code }) => {
      const script = typeof command === "string" ? command : (command.at(-1) ?? "");
      return { activity: [{ kind: "tool", line: `exit ${exit_code ?? "?"} $ ${clip(script)}` }] };
    },
  ),
  FileChange: rule(z.object({ changes: z.record(z.string(), z.object({ type: z.string() })) }), ({ changes }) => ({
    activity: Object.entries(changes).map(([path, change]) => ({ kind: "file", line: `${change.type} ${path}` })),
  })),
  McpToolCall: rule(
    z.object({ server: z.string(), tool: z.string(), status: z.string().optional() }),
    ({ server, tool, status }) => ({ activity: [{ kind: "tool", line: `mcp ${server}.${tool} ${status ?? ""}`.trim() }] }),
  ),
};

const RolloutWindow = z
  .object({ used_percent: z.number(), window_minutes: z.number().nullish(), resets_at: z.number().nullish() })
  .nullish();

const codexRules: Readonly<Record<string, Rule>> = {
  session_meta: rule(z.object({ cwd: z.string().optional(), originator: z.string().optional() }), (meta) => ({
    dir: meta.cwd,
    requestedBy: meta.originator,
  })),
  "event_msg:task_started": () => ({ turn: "working" }),
  "event_msg:task_complete": () => ({ turn: "completed" }),
  "event_msg:turn_aborted": rule(z.object({ reason: z.string().optional() }), ({ reason }) => ({
    turn: "completed",
    activity: [{ kind: "message", line: `turn aborted (${reason ?? "no reason given"})` }],
  })),
  "event_msg:token_count": rule(
    z.object({ rate_limits: z.object({ primary: RolloutWindow, secondary: RolloutWindow }).nullish() }),
    ({ rate_limits }) => {
      if (!rate_limits) return {};
      const window = (w: z.output<typeof RolloutWindow>) =>
        w ? { usedPercent: w.used_percent, windowDurationMins: w.window_minutes ?? null, resetsAt: w.resets_at ?? null } : null;
      const limits = toLimits({ limitId: null, primary: window(rate_limits.primary), secondary: window(rate_limits.secondary) });
      return limits.length === 0 ? {} : { limits };
    },
  ),
  "event_msg:item_completed": rule(z.object({ item: PayloadHead.loose() }), ({ item }) => itemRules[item.type]?.(item) ?? {}),
};

const codex: LogFormat = {
  depth: 4,
  sessionOf: (file) => new RegExp(`^rollout-.*-(${uuid})\\.jsonl$`).exec(basename(file))?.[1],
  read(raw) {
    const parsed = CodexLine.safeParse(raw);
    if (!parsed.success) return { activity: [] };
    const { timestamp, type, payload } = parsed.data;
    const sub = PayloadHead.safeParse(payload).data?.type;
    const match = codexRules[sub === undefined ? type : `${type}:${sub}`];
    return { activity: [], ...match?.(payload), at: dateOf(timestamp) };
  },
};

export const formats: Readonly<Record<Tool, LogFormat>> = { claude, codex };
