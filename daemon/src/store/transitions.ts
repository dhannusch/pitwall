import type { Job, JobId, JobState } from "@pitwall/protocol";

type Edge = { from: readonly JobState[]; to: JobState };

export const jobMoves = {
  start: { from: ["submitted", "idle"], to: "working" },
  idle: { from: ["submitted", "working"], to: "idle" },
  ask: { from: ["working"], to: "input-required" },
  answer: { from: ["input-required"], to: "working" },
  complete: { from: ["working"], to: "completed" },
  resume: { from: ["completed"], to: "working" },
  cancel: { from: ["submitted", "working", "input-required"], to: "canceled" },
  fail: { from: ["submitted", "working", "input-required"], to: "failed" },
} as const satisfies Record<string, Edge>;

export type JobMove = keyof typeof jobMoves;

export class IllegalMove extends Error {
  readonly job: JobId;
  readonly from: JobState;
  readonly move: JobMove;
  constructor(job: JobId, from: JobState, move: JobMove) {
    super(`job ${job} cannot ${move} from ${from}`);
    this.job = job;
    this.from = from;
    this.move = move;
  }
}

export function applyMove(job: Pick<Job, "id" | "state">, move: JobMove): JobState {
  const edge: Edge = jobMoves[move];
  if (edge.from.includes(job.state) || edge.to === job.state) return edge.to;
  throw new IllegalMove(job.id, job.state, move);
}
