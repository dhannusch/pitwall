import type { Worker } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";

export const workerName = (worker: Worker): string => worker.tool === "claude" ? "Claude Code" : "Codex";

const cells = 24;
const statuses = {
  allowed: { label: "Available", tone: "ok" },
  allowed_warning: { label: "Approaching limit", tone: "warn" },
  rejected: { label: "Limit reached", tone: "miss" },
} as const;

function reset(at: Date, now: number): string {
  const minutes = Math.ceil((at.getTime() - now) / 60_000);
  if (minutes <= 0) return "Reset due. Awaiting a new reading.";
  if (minutes < 60) return `Resets in ${minutes}m`;
  if (minutes < 1440) return `Resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `Resets in ${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
}

/** Claude reports window status as usage events, never a used percentage. */
export function meters(worker: Worker, now: number): string {
  return `<div class="windows">${(["5h", "week"] as const).map(window => {
    const limit = worker.limits.find(l => l.window === window);
    const value = worker.tool === "codex" ? limit?.usedPercent : undefined;
    const stale = limit !== undefined && limit.resetsAt.getTime() <= now;
    const label = window === "5h" ? "5-hour" : "Weekly";
    const status = limit?.status === undefined ? { label: "No reading", tone: "idle" } : statuses[limit.status];
    const shown = value === undefined ? 0 : Math.min(100, value);
    const filled = Math.round(shown / 100 * cells);
    const reading = value === undefined
      ? `<strong class="status tone-${status.tone}"><span class="led"></span>${status.label}</strong>`
      : `<strong class="figure">${esc(value)}<span>%</span></strong><span class="figure-label">used</span>`;
    return `<div class="window"><div class="window-line"><span>${label}</span><span class="reset">${limit === undefined ? "Waiting for the worker" : `<time datetime="${limit.resetsAt.toISOString()}" title="${esc(limit.resetsAt.toUTCString())}">${reset(limit.resetsAt, now)}</time>`}</span></div>
      <div class="window-reading">${reading}</div>
      ${value === undefined ? "" : `<div class="meter${stale ? " stale" : ""}" role="meter" aria-label="${workerName(worker)} ${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${shown}" aria-valuetext="${esc(value)}% used${stale ? ", last reading" : ""}">${'<span class="on"></span>'.repeat(filled)}${"<span></span>".repeat(cells - filled)}</div>`}</div>`;
  }).join("")}</div>${worker.tool === "claude" ? '<p class="plan-note">Status and reset times reported by Claude.</p>' : ""}`;
}
