import type { Event, JobState, Worker } from "@pitwall/protocol";

export type McpServer = {
  name: string;
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
};

/** What the loadout gives one job, pinned when the job first starts so a later save never changes it. */
export type JobSetup = {
  /** The job's own copy of the shared instructions. */
  instructions?: { file: string; text: string };
  /** A Claude plugin folder whose `skills/` folder links one folder per skill. Codex reads that `skills/` folder. */
  plugin?: string;
  model?: string;
  effort?: string;
  /** The tool's own value: a Claude permission mode, or a Codex sandbox mode. */
  permissions?: string;
  mcpServers: readonly McpServer[];
};

export type DriverStart = {
  task: string;
  dir: string;
  sessionId?: string;
  /** Every MCP server for the run: the bridge's and the loadout's. */
  mcpServers: readonly McpServer[];
  setup?: JobSetup;
  /** The daemon's own guidance for this job, added after the loadout's instructions. */
  guidance?: string;
};

/** The loadout's instructions and the daemon's guidance as one text, or undefined when there is neither. */
export function workerInstructions(setup: JobSetup | undefined, guidance: string | undefined): string | undefined {
  const parts = [setup?.instructions?.text, guidance].filter((part): part is string => Boolean(part?.trim()));
  return parts.length ? parts.join("\n\n") : undefined;
}

export type TurnOutcome = Extract<JobState, "completed" | "canceled" | "failed">;

export type DriverEvent =
  | ({ type: "activity" } & Pick<Event, "at" | "kind" | "line">)
  | { type: "limits"; limits: Worker["limits"] }
  /** `loginRefused` marks a turn that failed because the tool refused its own login. */
  | { type: "turn-end"; outcome: TurnOutcome; text: string; loginRefused?: true };

/**
 * One worker process for one job.
 *
 * `start` with `sessionId` resumes that session in a new process. `send` steers a running
 * turn, or starts the next turn when idle. `events` has one consumer and ends when the
 * process exits. `sessionId` is set once the tool reports it.
 */
export interface Driver {
  start(input: DriverStart): Promise<void>;
  send(text: string): Promise<void>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
  readonly events: AsyncIterable<DriverEvent>;
  readonly sessionId: string | undefined;
}
