import type { Event, JobState, Worker } from "@pitwall/protocol";

export type McpServer = {
  name: string;
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
};

export type DriverStart = {
  task: string;
  dir: string;
  sessionId?: string;
  mcpServers: readonly McpServer[];
};

export type TurnOutcome = Extract<JobState, "completed" | "canceled" | "failed">;

export type DriverEvent =
  | ({ type: "activity" } & Pick<Event, "at" | "kind" | "line">)
  | { type: "limits"; limits: Worker["limits"] }
  | { type: "turn-end"; outcome: TurnOutcome; text: string };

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
