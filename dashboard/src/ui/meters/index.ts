import type { Worker } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";

export const workerName = (worker: Worker): string => worker.tool === "claude" ? "Claude Code" : "Codex";

function reset(at: Date, now: number): string {
  const minutes = Math.ceil((at.getTime() - now) / 60_000);
  if (minutes <= 0) return "Reset due. Awaiting a new reading.";
  if (minutes < 60) return `Resets in ${minutes}m`;
  if (minutes < 1440) return `Resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `Resets in ${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
}

/** Claude reports window status as usage events, never a used percentage. */
export function meters(worker: Worker, now: number): string {
  return `<section class="plan-worker"><h3>${workerName(worker)} ${worker.plan === "unknown" ? "" : `<span>${esc(worker.plan)}</span>`}</h3>
    ${(["5h", "week"] as const).map(window => {
      const limit = worker.limits.find(l => l.window === window);
      const value = worker.tool === "codex" ? limit?.usedPercent : undefined;
      const stale = limit !== undefined && limit.resetsAt.getTime() <= now;
      const label = window === "5h" ? "5-hour window" : "Weekly window";
      const status = limit?.status;
      const reading = value !== undefined ? `${esc(value)}% used` : status === undefined ? "No reading" :
        { allowed: "Available", allowed_warning: "Approaching limit", rejected: "Limit reached" }[status];
      return `<div class="window"><div class="meter-label"><span>${label}</span><strong>${reading}</strong></div>
        ${value === undefined ? "" : `<div class="meter ${stale ? "stale" : ""}" role="meter" aria-label="${workerName(worker)} ${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, value)}" aria-valuetext="${esc(value)}% used${stale ? ", last reading" : ""}"><span style="width:${Math.min(100, value)}%"></span></div>`}
        <p class="reset">${limit === undefined ? "Waiting for the worker" : `<time datetime="${limit.resetsAt.toISOString()}" title="${esc(limit.resetsAt.toUTCString())}">${reset(limit.resetsAt, now)}</time>`}</p></div>`;
    }).join("")}
    ${worker.tool === "claude" ? '<p class="plan-note">Claude reports status and reset times, without a percentage.</p>' : ""}</section>`;
}
